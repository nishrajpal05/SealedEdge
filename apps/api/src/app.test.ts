import { describe, expect, it } from 'vitest';
import { hashOf } from '@sealededge/core';
import { MirrorClient } from '@sealededge/hedera';
import { createApp } from './app';
import type { ResolvedSeller, SellerDirectory } from './sellers';

const seller: ResolvedSeller = {
  name: 'momentum.sealededge.eth', topicId: '0.0.9', accountId: '0.0.100', assetTokenId: '0.0.555', capitalHbar: 20, band: { maxDrawdownPct: 20, maxPositionPct: 75 }, endpoint: null, source: 'env-fallback', sealHash: null, records: {},
};
const directory: SellerDirectory = {
  list: async () => [{ name: seller.name, topicId: seller.topicId, source: 'env-fallback', sealHash: null }],
  resolve: async (n) => (n === seller.name ? seller : null),
};

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const H = hashOf({});
const commit = { v: 1, t: 'commit', sellerId: seller.name, seq: 1, snapshotHash: H, decisionHash: H, specHash: H, ts: 1 };
const post = { v: 1, t: 'posttrade', sellerId: seller.name, seq: 1, decisionHash: H, action: 'HOLD', status: 'none', ts: 2 };

class FakeMirror extends MirrorClient {
  constructor() {
    super('http://unused');
  }
  override async topicMessages() {
    return [
      { consensus_timestamp: '10.000000001', message: b64(commit), sequence_number: 1, topic_id: '0.0.9' },
      { consensus_timestamp: '11.000000001', message: b64(post), sequence_number: 2, topic_id: '0.0.9' },
      { consensus_timestamp: '12.000000001', message: Buffer.from('garbage').toString('base64'), sequence_number: 3, topic_id: '0.0.9' },
    ];
  }
}

const app = createApp({ directory, mirror: new FakeMirror(), corsOrigins: ['http://localhost:5173'], cacheTtlMs: 0 });

describe('api', () => {
  it('serves health, readiness and security headers', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const ready = await app.request('/ready');
    expect(ready.status).toBe(200);
  });
  it('serves local soak progress without exposing seller secrets', async () => {
    const live = createApp({
      directory, mirror: new FakeMirror(), corsOrigins: ['http://localhost:5173'], cacheTtlMs: 0,
      getSoakStatus: async () => ({
        state: 'running', startedAt: 100, updatedAt: 200, durationMinutes: 10, expectedCycles: 20,
        completedCycles: 3, driverCycles: 5, driverTrades: 4,
        latestCycle: { seq: 3, action: 'BUY', swapStatus: 'executed', momentumBps: 12, note: null },
        events: [{ at: 200, level: 'info', message: 'Seller cycle #3: BUY, executed' }], checks: [], error: null,
      }),
    });
    const res = await live.request('/api/soak');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ state: 'running', completedCycles: 3, driverTrades: 4, latestCycle: { seq: 3 } });
  });
  it('lists sellers and returns a verified report, ignoring garbage messages', async () => {
    const list = (await (await app.request('/api/sellers')).json()) as { name: string }[];
    expect(list[0]!.name).toBe(seller.name);
    const report = (await (await app.request(`/api/sellers/${seller.name}/report`)).json()) as { summary: { cycles: number }; cycles: { status: string }[] };
    expect(report.summary.cycles).toBe(1);
    expect(report.cycles[0]!.status).toBe('hold');
  });
  it('ranks sellers in the market and reports an unrevealed seller honestly', async () => {
    const market = (await (await app.request('/api/market')).json()) as { name: string; score: number }[];
    expect(market[0]!.name).toBe(seller.name);
    const rp = (await (await app.request(`/api/sellers/${seller.name}/replay`)).json()) as { revealed: boolean };
    expect(rp.revealed).toBe(false);
  });
  it('404s unknown sellers and rejects writes', async () => {
    expect((await app.request('/api/sellers/nope.eth/report')).status).toBe(404);
    expect((await app.request('/api/sellers', { method: 'POST' })).status).toBe(405);
  });
});
