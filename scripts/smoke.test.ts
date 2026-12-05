import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLogger, type SellerReport } from '@sealededge/core';
import { FileSellerStore, runSellerCycle } from '@sealededge/agents';
import { defaultMomentumSpec, specHash } from '@sealededge/strategies';
import { createApp } from '../apps/api/src/app';
import { ASSET, FakeChain, SELLER_ACCOUNT } from '../packages/agents/src/testing/fakeChain';

/** End-to-end smoke: seller cycles -> topic -> mirror -> HTTP API -> verified report and leaderboard. */
describe('smoke: seller to public API', () => {
  it('serves a verified report and a ranked market for a seller that ran', async () => {
    const prices = [1, 1, 1, 1, 1, 1, 1, 1, 1.01, 1.03, 1.06, 1.1, 1.1, 1.08, 1.04, 1.0, 0.95, 0.9];
    const chain = new FakeChain(prices);
    const spec = defaultMomentumSpec({ poolContractId: '0.0.1', whbarTokenId: '0.0.2', assetTokenId: ASSET, assetSymbol: 'USDC', assetDecimals: 6 });
    const ctx = { sellerId: 'momentum.x.eth', topicId: '0.0.9', spec, specHash: specHash(spec) };
    const store = new FileSellerStore(await mkdtemp(join(tmpdir(), 'smoke-')));
    for (let i = 0; i < prices.length; i++) await runSellerCycle(ctx, { ledger: chain.ledger, venue: chain.venue, store, log: createLogger('t', {}, () => {}), now: () => 1 });

    const seller = { name: ctx.sellerId, topicId: '0.0.9', accountId: SELLER_ACCOUNT, assetTokenId: ASSET, capitalHbar: 20, band: spec.band, endpoint: null, source: 'env-fallback' as const, sealHash: specHash(spec), records: {} };
    const app = createApp({
      directory: { list: async () => [{ name: seller.name, topicId: seller.topicId, source: 'env-fallback', sealHash: seller.sealHash }], resolve: async (n) => (n === seller.name ? seller : null) },
      mirror: chain.mirror(), corsOrigins: ['http://localhost:5173'], cacheTtlMs: 0,
    });

    const report = (await (await app.request(`/api/sellers/${seller.name}/report`)).json()) as SellerReport;
    expect(report.summary.cycles).toBe(prices.length);
    expect(report.summary.failed).toBe(0);
    expect(report.summary.executed).toBeGreaterThanOrEqual(2);
    expect(report.seller.sealMatchesCommits).toBe(true);

    const market = (await (await app.request('/api/market')).json()) as { name: string; score: number }[];
    expect(market[0]).toMatchObject({ name: seller.name });
    expect(market[0]!.score).toBeGreaterThan(50);
    expect((await app.request('/health')).status).toBe(200);
  });
});
