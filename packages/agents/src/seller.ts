import { hashOf, type CommitMessage, type Logger, type PostTradeMessage, type Snapshot, type StrategySpec } from '@sealededge/core';
import type { Ledger } from '@sealededge/hedera';
import { getStrategy, type Strategy } from '@sealededge/strategies';
import { startLoop, type LoopHandle } from './loop';
import type { PrivateRecord, SellerStore } from './store';
import type { SwapResult, Venue } from './venue';

export interface SellerContext { sellerId: string; topicId: string; spec: StrategySpec; specHash: string }
export interface SellerDeps { ledger: Ledger; venue: Venue; store: SellerStore; log: Logger; now: () => number; strategy?: Strategy }
export interface CycleOutcome { seq: number; action: 'BUY' | 'SELL' | 'HOLD'; swap: SwapResult; commitTs: string; momentumBps: number | null }

const syncedStores = new WeakSet<SellerStore>();

export async function runSellerCycle(ctx: SellerContext, deps: SellerDeps): Promise<CycleOutcome> {
  await flushPendingPosttrades(ctx, deps);
  if (!syncedStores.has(deps.store)) {
    const local = await deps.store.all();
    let msgs: Awaited<ReturnType<Ledger['messages']>>['messages'] = [];
    try {
      msgs = (await deps.ledger.messages(ctx.topicId)).messages;
    } catch (err) {
      if (local.length === 0) throw err;
      deps.log.warn('could not sync chain sequence on startup; continuing with local store', { error: String((err as Error).message) });
    }
    const maxChainSeq = msgs.reduce((max, { msg }) => (msg.t === 'commit' && msg.sellerId === ctx.sellerId ? Math.max(max, msg.seq) : max), 0);
    deps.store.setMinNextSeq?.(maxChainSeq + 1);
    syncedStores.add(deps.store);
  }
  const uncommitted = (await deps.store.all()).filter((r) => !r.commitTs).sort((a, b) => a.seq - b.seq)[0];
  if (uncommitted) {
    const { messages } = await deps.ledger.messages(ctx.topicId);
    const landed = messages.find(({ msg }) => msg.t === 'commit' && msg.sellerId === ctx.sellerId && msg.seq === uncommitted.seq && msg.decisionHash === uncommitted.commit.decisionHash);
    if (landed) {
      await deps.store.update(uncommitted.seq, { commitTs: landed.consensusTimestamp, commitFailed: false });
      deps.log.warn('reconciled a commit whose submit or mirror lookup previously failed', { seq: uncommitted.seq, consensusTimestamp: landed.consensusTimestamp });
      return executeCommitted(ctx, deps, { ...uncommitted, commitTs: landed.consensusTimestamp }, landed.consensusTimestamp);
    }
    const colliding = messages.find(({ msg }) => msg.t === 'commit' && msg.sellerId === ctx.sellerId && msg.seq === uncommitted.seq);
    if (colliding) {
      await deps.store.update(uncommitted.seq, { commitTs: colliding.consensusTimestamp, commitFailed: true });
      deps.log.warn('uncommitted local seq already occupied on chain; advancing sequence', { seq: uncommitted.seq });
    } else {
      await deps.store.update(uncommitted.seq, { commitFailed: true });
      deps.log.warn('prior commit is not visible on the mirror; reusing its sequence number', { seq: uncommitted.seq });
    }
  }

  const { venue, store, now } = deps;
  const strategy = deps.strategy ?? getStrategy(ctx.spec.type);
  const sample = await venue.samplePool();
  await store.addSample(sample.price, sample.at);
  const [position, prices, seq] = await Promise.all([venue.position(), store.recentPrices(strategy.lookback(ctx.spec)), store.nextSeq()]);
  const snapshot: Snapshot = {
    v: 1, sellerId: ctx.sellerId, seq, asOf: sample.at, assetTokenId: ctx.spec.pair.assetTokenId,
    pool: { reserveHbar: sample.reserveHbar.toString(), reserveAsset: sample.reserveAsset.toString() },
    prices, position: { hbarTinybar: position.hbarTinybar.toString(), assetUnits: position.assetUnits.toString() },
  };
  const decision = strategy.decide(snapshot, ctx.spec);
  const commit: CommitMessage = { v: 1, t: 'commit', sellerId: ctx.sellerId, seq, snapshotHash: hashOf(snapshot), decisionHash: hashOf(decision), specHash: ctx.specHash, ts: now() };
  await store.put({ seq, snapshot, decision, commit, commitFailed: false });
  let stamped;
  try {
    stamped = await deps.ledger.submit(ctx.topicId, commit);
  } catch (err) {
    await store.update(seq, { commitFailed: true });
    deps.log.error('commit submit failed; swap skipped and sequence reserved for reconciliation', { seq, error: String((err as Error).message) });
    throw err;
  }
  await store.update(seq, { commitTs: stamped.consensusTimestamp, commitFailed: false });
  deps.log.info('committed', { action: decision.action, consensusTimestamp: stamped.consensusTimestamp, hcsSeq: stamped.sequenceNumber });
  return executeCommitted(ctx, deps, { seq, snapshot, decision, commit, commitTs: stamped.consensusTimestamp }, stamped.consensusTimestamp);
}

async function executeCommitted(ctx: SellerContext, deps: SellerDeps, rec: PrivateRecord, commitTs: string): Promise<CycleOutcome> {
  if (!commitTs) throw new Error(`seller invariant: refusing swap for seq ${rec.seq} without commit consensus timestamp`);
  const { venue, store, now } = deps;
  const { decision, commit, seq } = rec;
  const log = deps.log.child({ seq });
  let swap: SwapResult = { status: 'none' };
  if (decision.action !== 'HOLD') {
    try { swap = await venue.swap({ side: decision.action, amountIn: BigInt(decision.sizeIn) }); }
    catch (err) { swap = { status: 'failed', note: String((err as Error).message).slice(0, 180) }; }
    log.info('swap', { status: swap.status, txId: swap.txId, note: swap.note });
  }
  const posttrade: PostTradeMessage = {
    v: 1, t: 'posttrade', sellerId: ctx.sellerId, seq, decisionHash: commit.decisionHash,
    action: decision.action, status: swap.status, ...(swap.txId ? { txId: swap.txId } : {}),
    ...(swap.amountIn !== undefined ? { amountIn: swap.amountIn.toString() } : {}),
    ...(swap.amountOut !== undefined ? { amountOut: swap.amountOut.toString() } : {}),
    ...(swap.note ? { note: swap.note.slice(0, 200) } : {}), ts: now(),
  };
  await store.update(seq, { posttrade });
  await submitPosttrade(ctx, deps, seq, posttrade);
  return { seq, action: decision.action, swap, commitTs, momentumBps: decision.metrics.momentumBps ?? null };
}

async function submitPosttrade(ctx: SellerContext, deps: SellerDeps, seq: number, posttrade: PostTradeMessage): Promise<void> {
  try { const stamped = await deps.ledger.submit(ctx.topicId, posttrade); await deps.store.update(seq, { posttradeTs: stamped.consensusTimestamp }); }
  catch (err) { deps.log.error('posttrade submit failed, will retry next cycle', { seq, error: String((err as Error).message) }); }
}
async function flushPendingPosttrades(ctx: SellerContext, deps: SellerDeps): Promise<void> {
  for (const rec of await deps.store.pendingPosttrades()) if (rec.posttrade) await submitPosttrade(ctx, deps, rec.seq, rec.posttrade);
}
export function startSellerLoop(ctx: SellerContext, deps: SellerDeps, onCycle?: (o: CycleOutcome) => void): LoopHandle {
  return startLoop('seller', ctx.spec.intervalSec * 1000, () => runSellerCycle(ctx, deps), deps.log, onCycle);
}