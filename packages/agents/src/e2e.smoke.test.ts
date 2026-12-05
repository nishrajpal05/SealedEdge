import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzeSeller,
  createLogger,
  hashOf,
  type CommitMessage,
  type HcsMessage,
  type Mandate,
  type PostTradeMessage,
  type Stamped,
  type TxFacts,
  type VerifyInput,
} from '@sealededge/core';
import type { Ledger, MirrorClient, MirrorTx } from '@sealededge/hedera';
import { defaultMomentumSpec, replay, specHash } from '@sealededge/strategies';
import { RuleAllocator } from './buyer/allocator';
import { runBuyerCycle } from './buyer/buyer';
import { createBuyerServer } from './buyer/server';
import { BuyerStore } from './buyer/store';
import { verifyTransferPayment } from './payments/seller';
import { paymentMemo, PaymentRequired } from './payments/types';
import { runSellerCycle, type SellerContext } from './seller';
import { createSellerServer } from './server';
import { FileSellerStore } from './store';
import type { SwapRequest, SwapResult, Venue } from './venue';

const ASSET = '0.0.5449';
const spec = defaultMomentumSpec({
  poolContractId: '0.0.2661044',
  whbarTokenId: '0.0.15058',
  assetTokenId: ASSET,
  assetSymbol: 'USDC',
  assetDecimals: 6,
});
const ctx: SellerContext = { sellerId: 'momentum.sealededge.eth', topicId: '0.0.9001', spec, specHash: specHash(spec) };
const silent = createLogger('e2e-smoke', {}, () => {});

describe('end-to-end sealededge smoke test', () => {
  it('runs seller commit -> swap -> posttrade -> 402 fallback purchase -> buyer mirror -> replay -> kill switch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'se-e2e-'));
    const sellerStore = new FileSellerStore(join(dir, 'seller'));
    const buyerStore = new BuyerStore(join(dir, 'buyer.json'));

    const sellerMessages: Stamped<HcsMessage>[] = [];
    const buyerMessages: Stamped<HcsMessage>[] = [];
    const txs: Record<string, TxFacts> = {};
    const mirrorTxs: Record<string, MirrorTx[]> = {};
    let clock = 10_000;

    const ledger: Ledger = {
      async submit(topicId, msg): Promise<Stamped<HcsMessage>> {
        clock += 1;
        const target = topicId === ctx.topicId ? sellerMessages : buyerMessages;
        const stamped = { msg, consensusTimestamp: `${clock}.000000001`, sequenceNumber: target.length + 1 };
        target.push(stamped);
        return stamped;
      },
      async messages(topicId) {
        const target = topicId === ctx.topicId ? sellerMessages : buyerMessages;
        return { messages: target, rejected: 0 };
      },
    };

    const prices = [1.0, 1.0, 1.0, 1.0, 1.0, 1.01, 1.03, 1.06, 1.08, 1.1];
    let pIdx = 0;
    let sellerHbar = 40_00000000n;
    let sellerAsset = 0n;

    const sellerVenue: Venue = {
      async samplePool() {
        const price = prices[Math.min(pIdx++, prices.length - 1)]!;
        return { reserveHbar: 500_00000000n, reserveAsset: 500_000000n, price, at: clock * 1000 };
      },
      async position() {
        return { hbarTinybar: sellerHbar, assetUnits: sellerAsset };
      },
      async swap(req: SwapRequest): Promise<SwapResult> {
        clock += 2;
        const txId = `0.0.100@${clock}.000000001`;
        const fee = 50_000n;
        const out = req.side === 'BUY' ? 4_500_000n : 500_000_000n;
        if (req.side === 'BUY') {
          sellerHbar -= req.amountIn + fee;
          sellerAsset += out;
        } else {
          sellerAsset -= req.amountIn;
          sellerHbar += out - fee;
        }
        txs[txId] = {
          txId,
          consensusTimestamp: `${clock}.000000002`,
          result: 'SUCCESS',
          payer: '0.0.100',
          chargedFee: fee.toString(),
          hbarDelta: (req.side === 'BUY' ? -(req.amountIn + fee) : out - fee).toString(),
          tokenDeltas: { [ASSET]: (req.side === 'BUY' ? out : -req.amountIn).toString() },
        };
        return { status: 'executed', txId, amountIn: req.amountIn, amountOut: out };
      },
    };

    // 1. Run 10 seller cycles (warmup HOLDs followed by momentum BUY)
    for (let i = 0; i < 10; i++) {
      await runSellerCycle(ctx, { ledger, venue: sellerVenue, store: sellerStore, log: silent, now: () => clock * 1000 });
    }

    const commits = sellerMessages.filter((m): m is Stamped<CommitMessage> => m.msg.t === 'commit');
    const postTrades = sellerMessages.filter((m): m is Stamped<PostTradeMessage> => m.msg.t === 'posttrade');
    expect(commits).toHaveLength(10);
    expect(postTrades).toHaveLength(10);

    const verifyInput: VerifyInput = { commits, postTrades, txs, sellerAccountId: '0.0.100', assetTokenId: ASSET };
    const analysis = analyzeSeller(verifyInput, { capitalHbar: 20, band: spec.band, sealHash: ctx.specHash });
    expect(analysis.verify.summary.failed).toBe(0);
    expect(analysis.verify.summary.preCommitRatio).toBe(1);
    expect(analysis.verify.summary.executionMatchRatio).toBe(1);
    expect(analysis.verify.summary.verified).toBeGreaterThan(0);
    expect(analysis.score.provisional).toBe(false);
    expect(analysis.score.total).toBeGreaterThanOrEqual(50);

    // 2. Seller HTTP server: 402 -> transfer fallback -> 200 delivery, plus /reveal & replay
    const fakeMirror = {
      async awaitTransaction(txId: string) {
        const found = mirrorTxs[txId];
        if (!found) throw new Error('tx not found');
        return found;
      },
    } as unknown as MirrorClient;

    const sellerServer = createSellerServer({
      sellerId: ctx.sellerId,
      accountId: '0.0.100',
      spec,
      store: sellerStore,
      mirror: fakeMirror,
      priceTinybar: 5_000_000n,
      revealEnabled: () => true,
      usedPaymentsFile: join(dir, 'used.json'),
    });

    const latestBuy = [...postTrades].reverse().find((p) => p.msg.action === 'BUY' && p.msg.status === 'executed')!;
    expect(latestBuy).toBeDefined();
    const holdCycle = postTrades.find((p) => p.msg.action === 'HOLD');
    if (holdCycle) {
      const freeHold = await sellerServer.request(`/decisions/${holdCycle.msg.seq}`);
      expect(freeHold.status).toBe(200);
    }

    // 3. Buyer purchases via transfer fallback, verifies hashes, enforces mandate, mirrors swap
    const buyerSwaps: SwapRequest[] = [];
    const mandate: Mandate = { maxPerStrategy: 10, maxDrawdownPct: 15, paused: false };
    const buyerVenue: Venue = {
      samplePool: async () => ({ reserveHbar: 500_00000000n, reserveAsset: 500_000000n, price: 1.1, at: clock * 1000 }),
      position: async () => ({ hbarTinybar: 20_00000000n, assetUnits: 0n }),
      async swap(req: SwapRequest): Promise<SwapResult> {
        buyerSwaps.push(req);
        return { status: 'executed', txId: '0.0.200@99.1', amountIn: req.amountIn, amountOut: 4_000_000n };
      },
    };

    const buyerSummary = await runBuyerCycle({
      buyerId: 'buyer.sealededge.eth',
      decisionTopicId: '0.0.9002',
      assetDecimals: 6,
      minTradeHbar: 0.1,
      sellers: async () => [
        {
          name: ctx.sellerId,
          endpoint: 'http://seller.local',
          topicId: ctx.topicId,
          accountId: '0.0.100',
          capitalHbar: 20,
          band: spec.band,
          sealHash: ctx.specHash,
          priceTinybar: 5_000_000n,
        },
      ],
      loadHistory: async () => verifyInput,
      mandate: async () => mandate,
      purchaser: {
        async buy(_ep, sellerId, seq) {
          const r402 = await sellerServer.request(`/decisions/${seq}`);
          expect(r402.status).toBe(402);
          const req = PaymentRequired.parse(await r402.json());
          expect(req.x402Status).toBe('simulated');
          const payTxId = `0.0.200@${++clock}.1`;
          mirrorTxs[payTxId] = [
            {
              consensus_timestamp: `${clock}.1`,
              result: 'SUCCESS',
              transaction_id: payTxId,
              nonce: 0,
              memo_base64: Buffer.from(paymentMemo(sellerId, seq)).toString('base64'),
              transfers: [
                { account: '0.0.200', amount: -5_000_000 },
                { account: '0.0.100', amount: 5_000_000 },
              ],
              token_transfers: [],
            },
          ];
          const check = await verifyTransferPayment(fakeMirror, payTxId, req.fallback);
          expect(check.ok).toBe(true);
          const r200 = await sellerServer.request(`/decisions/${seq}`, { headers: { 'x-payment-tx': payTxId } });
          expect(r200.status).toBe(200);
          const body = (await r200.json()) as { seq: number; snapshot: unknown; decision: unknown };
          return { decision: body, rail: 'transfer-fallback', payTxId, amountTinybar: 5_000_000n };
        },
      },
      venue: buyerVenue,
      ledger,
      store: buyerStore,
      allocator: new RuleAllocator(),
      log: silent,
      now: () => clock * 1000,
    });

    expect(buyerSummary.paused).toBe(false);
    expect(buyerSwaps).toHaveLength(1);
    expect(buyerMessages.some((m) => m.msg.t === 'receipt' && m.msg.rail === 'transfer-fallback')).toBe(true);
    expect(buyerMessages.some((m) => m.msg.t === 'decision' && m.msg.action === 'buy')).toBe(true);

    // 4. Reveal & replay verification (including tamper detection)
    const revealRes = await sellerServer.request('/reveal');
    expect(revealRes.status).toBe(200);
    const revealed = (await revealRes.json()) as { spec: unknown; records: { seq: number; snapshot: never; decision: never }[] };
    const commitMap = new Map(commits.map((c) => [c.msg.seq, c.msg]));
    const replayRes = replay(revealed.spec, revealed.records, commitMap);
    expect(replayRes.matched).toBe(10);
    expect(replayRes.mismatched).toBe(0);

    // Tamper check
    const tampered = structuredClone(revealed.records);
    tampered[0]!.decision = { ...(tampered[0]!.decision as object), action: 'SELL' } as never;
    const tamperedReplay = replay(revealed.spec, tampered, commitMap);
    expect(tamperedReplay.mismatched).toBe(1);
    expect(hashOf(tampered[0]!.decision)).not.toBe(commits[0]!.msg.decisionHash);

    // 5. Kill switch stops trading
    const buyerServer = createBuyerServer({
      store: buyerStore,
      mandateName: 'buyer.sealededge.eth',
      readMandate: async () => mandate,
      controlToken: 'smoke-test-control-token',
      corsOrigins: ['http://localhost:5173'],
    });
    const killRes = await buyerServer.request('/control/kill', {
      method: 'POST',
      headers: { authorization: 'Bearer smoke-test-control-token' },
    });
    expect(killRes.status).toBe(200);
    const pausedSummary = await runBuyerCycle({
      buyerId: 'buyer.sealededge.eth',
      decisionTopicId: '0.0.9002',
      assetDecimals: 6,
      minTradeHbar: 0.1,
      sellers: async () => [],
      loadHistory: async () => verifyInput,
      mandate: async () => mandate,
      purchaser: { buy: async () => { throw new Error('must not buy when killed'); } },
      venue: buyerVenue,
      ledger,
      store: buyerStore,
      allocator: new RuleAllocator(),
      log: silent,
      now: () => clock * 1000,
    });
    expect(pausedSummary.paused).toBe(true);
    expect(buyerSwaps).toHaveLength(1);
  });
});
