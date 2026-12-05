import { describe, expect, it } from 'vitest';
import { createLogger, hashOf, type HcsMessage, type Stamped } from '@sealededge/core';
import type { Ledger } from '@sealededge/hedera';
import { defaultMomentumSpec, specHash } from '@sealededge/strategies';
import { FileSellerStore } from './store';
import { SellerEnv, sellerEnvFor } from './config';
import { runSellerCycle, type SellerContext } from './seller';
import type { SwapRequest, SwapResult, Venue } from './venue';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const spec = defaultMomentumSpec({ poolContractId: '0.0.1', whbarTokenId: '0.0.2', assetTokenId: '0.0.3', assetSymbol: 'USDC', assetDecimals: 6 });
const ctx: SellerContext = { sellerId: 'momentum.x.eth', topicId: '0.0.9', spec, specHash: specHash(spec) };
const silent = createLogger('t', {}, () => {});

function harness(prices: number[], opts: { failCommit?: boolean; failPost?: boolean; landThenTimeout?: boolean } = {}) {
  const calls: string[] = [];
  let postFailures = opts.failPost ? 1 : 0;
  let timeoutTriggered = false;
  const chain: Stamped<HcsMessage>[] = [];
  const ledger: Ledger = {
    async submit(_t, msg: HcsMessage): Promise<Stamped<HcsMessage>> {
      if (msg.t === 'commit' && opts.failCommit) throw new Error('mirror timeout');
      if (msg.t === 'commit' && opts.landThenTimeout && msg.seq === 8 && !timeoutTriggered) {
        timeoutTriggered = true;
        calls.push('submit:commit');
        chain.push({ msg, consensusTimestamp: '1008.000000000', sequenceNumber: 8 });
        throw new Error('mirror lookup timeout after consensus');
      }
      if (msg.t === 'posttrade' && postFailures-- > 0) throw new Error('hcs down');
      calls.push(`submit:${msg.t}`);
      const stamped = { msg, consensusTimestamp: `${1000 + calls.length}.000000000`, sequenceNumber: calls.length };
      chain.push(stamped);
      return stamped;
    },
    async messages() { return { messages: chain, rejected: 0 }; },
  };
  let i = 0;
  const venue: Venue = {
    async samplePool() {
      const price = prices[Math.min(i++, prices.length - 1)]!;
      return { reserveHbar: 1_000_000_000_000n, reserveAsset: 1_000_000_000n, price, at: 1_700_000_000_000 + i };
    },
    async position() { return { hbarTinybar: 10_000_000_000n, assetUnits: 0n }; },
    async swap(req: SwapRequest): Promise<SwapResult> {
      calls.push(`swap:${req.side}`);
      return { status: 'executed', txId: '0.0.7@1.1', amountIn: req.amountIn, amountOut: 123n };
    },
  };
  return { calls, ledger, venue };
}

const rising = [1, 1, 1, 1, 1, 1.01, 1.03, 1.06];
async function newStore() { return new FileSellerStore(await mkdtemp(join(tmpdir(), 'se-'))); }

describe('runSellerCycle', () => {
  it('commits, waits for consensus, THEN executes, THEN writes the post-trade record', async () => {
    const h = harness(rising); const store = await newStore();
    const deps = { ledger: h.ledger, venue: h.venue, store, log: silent, now: () => 1 };
    let out;
    for (let n = 0; n < rising.length; n++) out = await runSellerCycle(ctx, deps);
    expect(out!.action).toBe('BUY');
    expect(h.calls.slice(-3)).toEqual(['submit:commit', 'swap:BUY', 'submit:posttrade']);
  });

  it('never executes when the commit cannot reach consensus and reuses the missing sequence', async () => {
    const h = harness(rising, { failCommit: true }); const store = await newStore();
    const deps = { ledger: h.ledger, venue: h.venue, store, log: silent, now: () => 1 };
    for (let n = 0; n < rising.length; n++) await runSellerCycle(ctx, deps).catch(() => {});
    await expect(runSellerCycle(ctx, deps)).rejects.toThrow(/mirror timeout/);
    expect(h.calls.some((c) => c.startsWith('swap'))).toBe(false);
    expect((await store.all()).map((r) => r.seq)).toEqual([1]);
  }, 15_000);

  it('reconciles a landed commit after timestamp lookup timeout without duplicating its sequence', async () => {
    const h = harness(rising, { landThenTimeout: true }); const store = await newStore();
    const deps = { ledger: h.ledger, venue: h.venue, store, log: silent, now: () => 1 };
    for (let i = 0; i < 7; i++) await runSellerCycle(ctx, deps);
    await expect(runSellerCycle(ctx, deps)).rejects.toThrow(/mirror lookup timeout/);
    expect(h.calls.filter((c) => c === 'swap:BUY')).toHaveLength(0);
    const recovered = await runSellerCycle(ctx, deps);
    expect(recovered.seq).toBe(8);
    expect(recovered.swap.status).toBe('executed');
    expect(h.calls.filter((c) => c === 'submit:commit')).toHaveLength(8);
    expect((await store.all()).map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('stores private snapshot+decision whose hashes equal the committed hashes (tamper is detectable)', async () => {
    const h = harness(rising); const store = await newStore();
    await runSellerCycle(ctx, { ledger: h.ledger, venue: h.venue, store, log: silent, now: () => 1 });
    const rec = (await store.get(1))!;
    expect(hashOf(rec.snapshot)).toBe(rec.commit.snapshotHash);
    expect(hashOf(rec.decision)).toBe(rec.commit.decisionHash);
    expect(hashOf({ ...rec.decision, action: 'SELL' as const })).not.toBe(rec.commit.decisionHash);
    expect(hashOf({ ...rec.snapshot, prices: [...rec.snapshot.prices.slice(0, -1), 99] })).not.toBe(rec.commit.snapshotHash);
  });

  it('writes a post-trade record for HOLD cycles too, without swapping', async () => {
    const h = harness([1]); const store = await newStore();
    const out = await runSellerCycle(ctx, { ledger: h.ledger, venue: h.venue, store, log: silent, now: () => 1 });
    expect(out.action).toBe('HOLD');
    expect(h.calls).toEqual(['submit:commit', 'submit:posttrade']);
  });

  it('retries a failed post-trade submit at the start of the next cycle', async () => {
    const h = harness([1], { failPost: true }); const store = await newStore();
    const deps = { ledger: h.ledger, venue: h.venue, store, log: silent, now: () => 1 };
    await runSellerCycle(ctx, deps);
    expect((await store.pendingPosttrades()).length).toBe(1);
    await runSellerCycle(ctx, deps);
    expect((await store.pendingPosttrades()).length).toBe(0);
    expect((await store.get(1))!.posttradeTs).toBeDefined();
  });

  it('syncs sequence numbers from existing HCS commits when local store is empty (prevents duplicate seq collisions)', async () => {
    const h = harness([1]);
    // Pre-populate the chain with commits up to seq 5 as if an earlier instance ran before disk reset.
    await h.ledger.submit(ctx.topicId, {
      v: 1, t: 'commit', sellerId: ctx.sellerId, seq: 5,
      snapshotHash: 'a'.repeat(64), decisionHash: 'b'.repeat(64), specHash: ctx.specHash, ts: 1,
    });
    const store = await newStore();
    const out = await runSellerCycle(ctx, { ledger: h.ledger, venue: h.venue, store, log: silent, now: () => 1 });
    expect(out.seq).toBe(6);
  });

  it('maps SELLER_<KEY>_REVEAL onto SellerEnv.REVEAL via sellerEnvFor', () => {
    const parsed = SellerEnv.parse(sellerEnvFor('MOMENTUM', {
      ENS_ROOT_NAME: 'sealededge.eth',
      SAUCERSWAP_ROUTER_ID: '0.0.19264',
      SELLER_MOMENTUM_ID: '0.0.100',
      SELLER_MOMENTUM_KEY: 'a'.repeat(64),
      SELLER_MOMENTUM_TOPIC_ID: '0.0.200',
      SELLER_MOMENTUM_REVEAL: 'true',
    }));
    expect(parsed.REVEAL).toBe(true);
  });
});