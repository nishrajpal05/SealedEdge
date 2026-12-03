import {
  hashOf,
  type CommitMessage,
  type Logger,
  type PostTradeMessage,
  type Snapshot,
  type StrategySpec,
} from '@sealededge/core';
import type { Ledger } from '@sealededge/hedera';
import { getStrategy } from '@sealededge/strategies';
import { startLoop, type LoopHandle } from './loop';
import type { SellerStore } from './store';
import type { SwapResult, Venue } from './venue';

export interface SellerContext {
  sellerId: string;
  topicId: string;
  spec: StrategySpec;
  specHash: string;
}

export interface SellerDeps {
  ledger: Ledger;
  venue: Venue;
  store: SellerStore;
  log: Logger;
  now: () => number;
}

export interface CycleOutcome {
  seq: number;
  action: 'BUY' | 'SELL' | 'HOLD';
  swap: SwapResult;
  commitTs: string;
  momentumBps: number | null;
}


export async function runSellerCycle(ctx: SellerContext, deps: SellerDeps): Promise<CycleOutcome> {
  const { ledger, venue, store, now } = deps;
  await flushPendingPosttrades(ctx, deps);

  const strategy = getStrategy(ctx.spec.type);
  const sample = await venue.samplePool();
  await store.addSample(sample.price, sample.at);
  const [position, prices, seq] = await Promise.all([
    venue.position(),
    store.recentPrices(strategy.lookback(ctx.spec)),
    store.nextSeq(),
  ]);
  const log = deps.log.child({ seq });

  const snapshot: Snapshot = {
    v: 1,
    sellerId: ctx.sellerId,
    seq,
    asOf: sample.at,
    assetTokenId: ctx.spec.pair.assetTokenId,
    pool: { reserveHbar: sample.reserveHbar.toString(), reserveAsset: sample.reserveAsset.toString() },
    prices,
    position: { hbarTinybar: position.hbarTinybar.toString(), assetUnits: position.assetUnits.toString() },
  };
  const decision = strategy.decide(snapshot, ctx.spec);
  const commit: CommitMessage = {
    v: 1,
    t: 'commit',
    sellerId: ctx.sellerId,
    seq,
    snapshotHash: hashOf(snapshot),
    decisionHash: hashOf(decision),
    specHash: ctx.specHash,
    ts: now(),
  };

  await store.put({ seq, snapshot, decision, commit });
  const stamped = await ledger.submit(ctx.topicId, commit);
  await store.update(seq, { commitTs: stamped.consensusTimestamp });
  log.info('committed', { action: decision.action, consensusTimestamp: stamped.consensusTimestamp, hcsSeq: stamped.sequenceNumber });


  let swap: SwapResult = { status: 'none' };
  if (decision.action !== 'HOLD') {
    try {
      swap = await venue.swap({ side: decision.action, amountIn: BigInt(decision.sizeIn) });
    } catch (err) {
      swap = { status: 'failed', note: String((err as Error).message).slice(0, 180) };
    }
    log.info('swap', { status: swap.status, txId: swap.txId, note: swap.note });
  }

  const posttrade: PostTradeMessage = {
    v: 1,
    t: 'posttrade',
    sellerId: ctx.sellerId,
    seq,
    decisionHash: commit.decisionHash,
    action: decision.action,
    status: swap.status,
    ...(swap.txId ? { txId: swap.txId } : {}),
    ...(swap.amountIn !== undefined ? { amountIn: swap.amountIn.toString() } : {}),
    ...(swap.amountOut !== undefined ? { amountOut: swap.amountOut.toString() } : {}),
    ...(swap.note ? { note: swap.note.slice(0, 200) } : {}),
    ts: now(),
  };
  await store.update(seq, { posttrade });
  await submitPosttrade(ctx, deps, seq, posttrade);

  return { seq, action: decision.action, swap, commitTs: stamped.consensusTimestamp, momentumBps: decision.metrics.momentumBps ?? null };
}

async function submitPosttrade(ctx: SellerContext, deps: SellerDeps, seq: number, posttrade: PostTradeMessage): Promise<void> {
  try {
    const stamped = await deps.ledger.submit(ctx.topicId, posttrade);
    await deps.store.update(seq, { posttradeTs: stamped.consensusTimestamp });
  } catch (err) {
    
    deps.log.error('posttrade submit failed, will retry next cycle', { seq, error: String((err as Error).message) });
  }
}

async function flushPendingPosttrades(ctx: SellerContext, deps: SellerDeps): Promise<void> {
  for (const rec of await deps.store.pendingPosttrades()) {
    if (rec.posttrade) await submitPosttrade(ctx, deps, rec.seq, rec.posttrade);
  }
}


export function startSellerLoop(ctx: SellerContext, deps: SellerDeps, onCycle?: (o: CycleOutcome) => void): LoopHandle {
  return startLoop('seller', ctx.spec.intervalSec * 1000, () => runSellerCycle(ctx, deps), deps.log, onCycle);
}
