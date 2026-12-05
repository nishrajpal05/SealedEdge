import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger, verifySeller } from '@sealededge/core';
import { collectVerifyInput } from '@sealededge/hedera';
import { defaultMomentumSpec, specHash } from '@sealededge/strategies';
import { runSellerCycle } from './seller';
import { FileSellerStore } from './store';
import { ASSET, FakeChain, SELLER_ACCOUNT } from './testing/fakeChain';

const spec = defaultMomentumSpec({ poolContractId: '0.0.1', whbarTokenId: '0.0.2', assetTokenId: ASSET, assetSymbol: 'USDC', assetDecimals: 6 });
// flat, rise (momentum BUY), fall (momentum SELL)
const prices = [1, 1, 1, 1, 1, 1, 1, 1, 1.01, 1.03, 1.06, 1.1, 1.1, 1.08, 1.04, 1.0, 0.95, 0.9, 0.9, 0.9];

async function run() {
  const chain = new FakeChain(prices);
  const store = new FileSellerStore(await mkdtemp(join(tmpdir(), 'int-')));
  const ctx = { sellerId: 'momentum.x.eth', topicId: '0.0.9', spec, specHash: specHash(spec) };
  const deps = { ledger: chain.ledger, venue: chain.venue, store, log: createLogger('t', {}, () => {}), now: () => 1 };
  for (let i = 0; i < prices.length; i++) await runSellerCycle(ctx, deps);
  return { chain, collect: () => collectVerifyInput(chain.mirror(), { topicId: '0.0.9', accountId: SELLER_ACCOUNT, assetTokenId: ASSET }) };
}

describe('integration: commit -> execute -> verify', () => {
  it('every trade is committed before execution and matches the chain', async () => {
    const { collect } = await run();
    const out = verifySeller(await collect());
    expect(out.summary.cycles).toBe(prices.length);
    expect(out.summary.executed).toBeGreaterThanOrEqual(2);
    expect(out.cycles.some((c) => c.action === 'BUY' && c.status === 'verified')).toBe(true);
    expect(out.cycles.some((c) => c.action === 'SELL' && c.status === 'verified')).toBe(true);
    expect(out.summary).toMatchObject({ failed: 0, pending: 0, preCommitRatio: 1, executionMatchRatio: 1, specConsistent: true });
    expect(out.anomalies).toEqual([]);
  });

  it('detects a post-trade record edited after the fact', async () => {
    const { chain, collect } = await run();
    const i = chain.topic.findIndex((m) => Buffer.from(m.message, 'base64').toString().includes('"status":"executed"'));
    const msg = JSON.parse(Buffer.from(chain.topic[i]!.message, 'base64').toString()) as { amountOut: string };
    msg.amountOut = String(BigInt(msg.amountOut) + 5000n);
    chain.topic[i]!.message = Buffer.from(JSON.stringify(msg)).toString('base64');
    const out = verifySeller(await collect());
    expect(out.summary.failed).toBeGreaterThanOrEqual(1);
  });

  it('detects an execution that did not come after its commit (backdated commit)', async () => {
    const { chain, collect } = await run();
    const post = chain.topic.find((m) => Buffer.from(m.message, 'base64').toString().includes('"status":"executed"'))!;
    const txId = (JSON.parse(Buffer.from(post.message, 'base64').toString()) as { txId: string }).txId;
    chain.txs.get(txId)![0]!.consensus_timestamp = '1.000000000'; // executed "before" everything
    const out = verifySeller(await collect());
    expect(out.summary.preCommitRatio).toBeLessThan(1);
  });
});
