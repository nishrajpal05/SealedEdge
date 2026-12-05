import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBuyerServer } from './server';
import { BuyerStore } from './store';

const make = async () => {
  const store = new BuyerStore(join(await mkdtemp(join(tmpdir(), 'bs-')), 's.json'));
  const app = createBuyerServer({ store, mandateName: 'buyer.x.eth', readMandate: async () => ({ maxPerStrategy: 5, maxDrawdownPct: 10, paused: false }), controlToken: 'secret-token-123456', corsOrigins: ['http://localhost:5173'] });
  return { store, app };
};

describe('buyer server', () => {
  it('serves status publicly', async () => {
    const { app } = await make();
    const body = (await (await app.request('/status')).json()) as { killed: boolean; mandate: { maxPerStrategy: number } };
    expect(body.killed).toBe(false);
    expect(body.mandate.maxPerStrategy).toBe(5);
  });
  it('kill switch needs the token', async () => {
    const { app, store } = await make();
    expect((await app.request('/control/kill', { method: 'POST' })).status).toBe(401);
    expect((await app.request('/control/kill', { method: 'POST', headers: { authorization: 'Bearer wrong-token-1234567' } })).status).toBe(401);
    expect((await store.get()).killed).toBe(false);
    expect((await app.request('/control/kill', { method: 'POST', headers: { authorization: 'Bearer secret-token-123456' } })).status).toBe(200);
    expect((await store.get()).killed).toBe(true);
    await app.request('/control/resume', { method: 'POST', headers: { authorization: 'Bearer secret-token-123456' } });
    expect((await store.get()).killed).toBe(false);
  });
  it('reports /health and /ready accurately', async () => {
    const { app } = await make();
    expect((await app.request('/health')).status).toBe(200);
    expect((await app.request('/ready')).status).toBe(200);
  });
  it('invokes onKillChange callback when kill state toggles', async () => {
    const store = new BuyerStore(join(await mkdtemp(join(tmpdir(), 'bs-cb-')), 's.json'));
    const events: boolean[] = [];
    const app = createBuyerServer({
      store,
      mandateName: 'buyer.x.eth',
      readMandate: async () => ({ maxPerStrategy: 5, maxDrawdownPct: 10, paused: false }),
      controlToken: 'secret-token-123456',
      corsOrigins: ['http://localhost:5173'],
      onKillChange: (k) => { events.push(k); },
    });
    expect((await app.request('/control/kill', { method: 'POST', headers: { authorization: 'Bearer secret-token-123456' } })).status).toBe(200);
    expect((await app.request('/control/resume', { method: 'POST', headers: { authorization: 'Bearer secret-token-123456' } })).status).toBe(200);
    expect(events).toEqual([true, false]);
  });
});
