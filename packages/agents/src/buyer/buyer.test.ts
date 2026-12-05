import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger, hashOf, type CommitMessage, type HcsMessage, type Mandate, type PostTradeMessage, type Stamped, type TxFacts, type VerifyInput } from '@sealededge/core';
import type { Ledger } from '@sealededge/hedera';
import { RuleAllocator } from './allocator';
import { evaluatePurchaseGate, runBuyerCycle, type BuyerDeps, type SellerRef } from './buyer';
import { BuyerStore } from './store';
import type { PurchaseResult } from '../payments/buyer';
import type { SwapRequest, SwapResult, Venue } from '../venue';

const H = (c: string) => c.repeat(64);
const ASSET = '0.0.555';
const ref: SellerRef = {
  name: 'momentum.x.eth', endpoint: 'http://seller', topicId: '0.0.9', accountId: '0.0.100', capitalHbar: 20,
  band: { maxDrawdownPct: 20, maxPositionPct: 75 }, sealHash: H('c'), priceTinybar: 5_000_000n,
};

type T = { action: 'BUY' | 'SELL'; hbar: number; units: number };

/** A seller history with fully verifiable executed trades, plus one fresh uncovered commit. */
function history(trades: T[], latest: { snapshot: unknown; decision: unknown }, specHash = H('c')): VerifyInput {
  const commits: Stamped<CommitMessage>[] = [];
  const postTrades: Stamped<PostTradeMessage>[] = [];
  const txs: Record<string, TxFacts> = {};
  trades.forEach((t, i) => {
    const seq = i + 1;
    const base = 1000 + seq * 10;
    const txId = `0.0.100@${base}.1`;
    commits.push({ msg: { v: 1, t: 'commit', sellerId: ref.name, seq, snapshotHash: H('a'), decisionHash: H('b'), specHash, ts: 0 }, consensusTimestamp: `${base}.000000000`, sequenceNumber: seq * 2 - 1 });
    const hbar = BigInt(Math.round(t.hbar * 1e8));
    const units = BigInt(t.units);
    postTrades.push({
      msg: { v: 1, t: 'posttrade', sellerId: ref.name, seq, decisionHash: H('b'), action: t.action, status: 'executed', txId, amountIn: (t.action === 'BUY' ? hbar : units).toString(), amountOut: (t.action === 'BUY' ? units : hbar).toString(), ts: 0 },
      consensusTimestamp: `${base + 5}.000000000`, sequenceNumber: seq * 2,
    });
    txs[txId] = {
      txId, consensusTimestamp: `${base + 2}.000000000`, result: 'SUCCESS', payer: '0.0.100', chargedFee: '50000',
      hbarDelta: (t.action === 'BUY' ? -(hbar + 50000n) : hbar - 50000n).toString(),
      tokenDeltas: { [ASSET]: (t.action === 'BUY' ? units : -units).toString() },
    };
  });
  const seq = trades.length + 1;
  commits.push({ msg: { v: 1, t: 'commit', sellerId: ref.name, seq, snapshotHash: hashOf(latest.snapshot), decisionHash: hashOf(latest.decision), specHash, ts: 0 }, consensusTimestamp: `${2000 + seq}.000000000`, sequenceNumber: 999 });
  return { commits, postTrades, txs, sellerAccountId: '0.0.100', assetTokenId: ASSET };
}

const calm: T[] = Array.from({ length: 12 }, (_, i) => ({ action: i % 2 ? ('SELL' as const) : ('BUY' as const), hbar: 1, units: 1_000_000 }));
const buyDecision = { v: 1, action: 'BUY', sizeIn: '500000000', inAsset: 'HBAR', reason: 'signal-buy', metrics: {} };
const snapshot = { v: 1, any: 'snapshot' };

async function harness(opts: { trades?: T[]; mandate?: () => Mandate; delivered?: { snapshot: unknown; decision: unknown }; rail?: PurchaseResult['rail']; specHash?: string; decision?: unknown } = {}) {
  const decision = opts.decision ?? buyDecision;
  const logged: HcsMessage[] = [];
  const swaps: SwapRequest[] = [];
  const purchases: number[] = [];
  let mandate: () => Mandate = opts.mandate ?? (() => ({ maxPerStrategy: 10, maxDrawdownPct: 15, paused: false }));
  const ledger: Ledger = {
    async submit(_t, msg) {
      logged.push(msg);
      return { msg, consensusTimestamp: '1.1', sequenceNumber: logged.length };
    },
    async messages() {
      return { messages: [], rejected: 0 };
    },
  };
  const venue: Venue = {
    samplePool: async () => ({ reserveHbar: 1n, reserveAsset: 1n, price: 1, at: 0 }),
    position: async () => ({ hbarTinybar: 0n, assetUnits: 0n }),
    async swap(r): Promise<SwapResult> {
      swaps.push(r);
      return r.side === 'BUY'
        ? { status: 'executed', txId: 't', amountIn: r.amountIn, amountOut: r.amountIn / 100n }
        : { status: 'executed', txId: 't', amountIn: r.amountIn, amountOut: r.amountIn * 100n };
    },
  };
  const input = history(opts.trades ?? calm, { snapshot, decision }, opts.specHash);
  const deps: BuyerDeps = {
    buyerId: 'buyer.x.eth', decisionTopicId: '0.0.77', assetDecimals: 6, minTradeHbar: 0.1,
    sellers: async () => [ref],
    loadHistory: async () => input,
    mandate: async () => mandate(),
    purchaser: {
      async buy(): Promise<PurchaseResult> {
        purchases.push(1);
        return { decision: { seq: input.commits.length, ...(opts.delivered ?? { snapshot, decision }) }, rail: opts.rail ?? 'x402', amountTinybar: 5_000_000n, ...(opts.rail === 'transfer-fallback' ? { payTxId: '0.0.5@1.1' } : {}) };
      },
    },
    venue, ledger, store: new BuyerStore(join(await mkdtemp(join(tmpdir(), 'buyer-')), 's.json')),
    allocator: new RuleAllocator(), log: createLogger('t', {}, () => {}), now: () => 1,
  };
  return { deps, logged, swaps, purchases, setMandate: (m: () => Mandate) => (mandate = m) };
}

describe('buyer cycle', () => {
  it('pays, verifies the delivered hashes, and mirrors a BUY within the mandate, logging the reason to HCS', async () => {
    const h = await harness();
    const out = await runBuyerCycle(h.deps);
    expect(h.purchases).toHaveLength(1);
    expect(h.swaps).toEqual([{ side: 'BUY', amountIn: 500_000_000n }]);
    expect(out.actions[0]).toMatchObject({ action: 'buy' });
    const log = h.logged.find((m) => m.t === 'decision');
    expect(log).toMatchObject({ t: 'decision', action: 'buy', seller: ref.name });
    expect(log && 'reason' in log && log.reason).toMatch(/mirrored BUY/);
  });

  it('caps the mirrored size to what the mandate allows', async () => {
    const h = await harness({ mandate: () => ({ maxPerStrategy: 3, maxDrawdownPct: 15, paused: false }) });
    await runBuyerCycle(h.deps);
    // budget = 3 * score ~0.82 = ~2.4 HBAR, below the seller's 5 HBAR
    const spent = Number(h.swaps[0]!.amountIn) / 1e8;
    expect(spent).toBeLessThanOrEqual(3);
    expect(spent).toBeGreaterThan(0);
  });

  it('pause flag stops paying and trading within one cycle, and the pause is logged', async () => {
    const h = await harness({ mandate: () => ({ maxPerStrategy: 10, maxDrawdownPct: 15, paused: true }) });
    const out = await runBuyerCycle(h.deps);
    expect(out.paused).toBe(true);
    expect(h.purchases).toHaveLength(0);
    expect(h.swaps).toHaveLength(0);
    expect(h.logged.some((m) => m.t === 'decision' && m.action === 'pause')).toBe(true);
  });

  it('fails safe (no trading) when the ENS mandate cannot be read', async () => {
    const h = await harness();
    h.deps.mandate = async () => {
      throw new Error('rpc down');
    };
    const out = await runBuyerCycle(h.deps);
    expect(out.paused).toBe(true);
    expect(h.swaps).toHaveLength(0);
  });

  it('kill switch blocks everything', async () => {
    const h = await harness();
    await h.deps.store.update((s) => void (s.killed = true));
    await runBuyerCycle(h.deps);
    expect(h.purchases).toHaveLength(0);
  });

  it('trims exposure when the owner lowers the cap', async () => {
    const h = await harness();
    await runBuyerCycle(h.deps); // buys ~5 HBAR worth
    const held = Number(BigInt((await h.deps.store.get()).holdings[ref.name]!)) / 1e6;
    expect(held).toBeGreaterThan(4);
    h.setMandate(() => ({ maxPerStrategy: 2, maxDrawdownPct: 15, paused: false }));
    await runBuyerCycle(h.deps);
    const after = Number(BigInt((await h.deps.store.get()).holdings[ref.name]!)) / 1e6;
    expect(after).toBeLessThan(held);
    expect(h.swaps.some((s) => s.side === 'SELL')).toBe(true);
  });

  it('drops a seller that drifts outside its declared band for 3 consecutive trades, without paying it', async () => {
    const drifting: T[] = [...calm, ...Array.from({ length: 3 }, () => ({ action: 'BUY' as const, hbar: 16, units: 16_000_000 }))];
    const h = await harness({ trades: drifting });
    const out = await runBuyerCycle(h.deps);
    expect(out.actions[0]).toMatchObject({ action: 'drop' });
    expect(out.actions[0]!.reason).toMatch(/consecutive/);
    expect(h.purchases).toHaveLength(0);
    const dropLog = h.logged.find((m) => m.t === 'decision' && m.action === 'drop');
    expect(dropLog && 'reason' in dropLog && dropLog.reason).toMatch(/stopped paying/);
    await runBuyerCycle(h.deps);
    expect(h.purchases).toHaveLength(0); // stays dropped
  });

  it('drops a seller whose commitments carry a different spec hash than the ENS seal', async () => {
    const h = await harness({ specHash: H('e') });
    const out = await runBuyerCycle(h.deps);
    expect(out.actions[0]!.reason).toMatch(/ENS seal/);
  });

  it('refuses to execute a delivered decision that does not match its HCS commitment, and drops the seller', async () => {
    const h = await harness({ delivered: { snapshot, decision: { ...buyDecision, action: 'SELL' } } });
    const out = await runBuyerCycle(h.deps);
    expect(h.swaps).toHaveLength(0);
    expect(out.actions.some((a) => a.action === 'drop' && /does not match its HCS commitment/.test(a.reason))).toBe(true);
  });

  it('writes an HCS receipt when the transfer fallback rail was used', async () => {
    const h = await harness({ rail: 'transfer-fallback' });
    await runBuyerCycle(h.deps);
    expect(h.logged.find((m) => m.t === 'receipt')).toMatchObject({ rail: 'transfer-fallback', txId: '0.0.5@1.1' });
  });

  it('skips paying when public post-trade already proves HOLD', async () => {
    const h = await harness();
    const seq = (await h.deps.loadHistory(ref)).commits.slice(-1)[0]!.msg.seq;
    const origLoad = h.deps.loadHistory;
    h.deps.loadHistory = async (s) => {
      const inp = await origLoad(s);
      return {
        ...inp,
        postTrades: [
          ...inp.postTrades,
          { msg: { v: 1, t: 'posttrade', sellerId: ref.name, seq, decisionHash: inp.commits.slice(-1)[0]!.msg.decisionHash, action: 'HOLD', status: 'none', ts: 1 }, consensusTimestamp: '2050.0', sequenceNumber: 1000 },
        ],
      };
    };
    const out = await runBuyerCycle(h.deps);
    expect(h.purchases).toHaveLength(0);
    expect(out.actions[0]!.reason).toMatch(/avoided decision fee/);
  });

  it('blocks negative-EV buys via evaluatePurchaseGate and allows profitable ones', async () => {
    const bad = evaluatePurchaseGate({ priceHbar: 0.05, roomHbar: 5, minTradeHbar: 0.1, returnPct: 1, executions: 6, estimatedRoundTripGasHbar: 1.75 });
    expect(bad.allow).toBe(false);
    expect(bad.reason).toMatch(/does not exceed costs/);

    const good = evaluatePurchaseGate({ priceHbar: 0.05, roomHbar: 10, minTradeHbar: 0.1, returnPct: 15, executions: 2, estimatedRoundTripGasHbar: 0.1 });
    expect(good.allow).toBe(true);

    const h = await harness();
    h.deps.edgeGate = { enabled: true, fallbackRoundTripGasHbar: 1.75 };
    const out = await runBuyerCycle(h.deps);
    expect(h.purchases).toHaveLength(0);
    expect(out.actions[0]!.reason).toMatch(/does not exceed costs/);
  });

  it('bounds repeated purchase retries per sequence so broken sellers do not stall forever', async () => {
    const h = await harness();
    h.deps.purchaser = { buy: async () => { throw new Error('endpoint down'); } };
    await runBuyerCycle(h.deps);
    await runBuyerCycle(h.deps);
    const third = await runBuyerCycle(h.deps);
    expect(third.actions.some((a) => /after 3 failed fetch attempts/.test(a.reason))).toBe(true);
    // Once marked seen, 4th cycle skips cleanly without retrying
    const fourth = await runBuyerCycle(h.deps);
    expect(fourth.actions).toHaveLength(0);
  });
});
