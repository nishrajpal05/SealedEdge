import { timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { createLogger, describeError, type Mandate } from '@sealededge/core';
import { ipRateLimit } from '../httpLimit';
import type { BuyerStore } from './store';

export interface BuyerServerDeps {
  store: BuyerStore;
  mandateName: string;
  readMandate: () => Promise<Mandate>;
  controlToken: string;
  corsOrigins: string[];
  /** Optional persistence callback (e.g. write kill/resume event to HCS) so disk wipes do not clear kill state. */
  onKillChange?: (killed: boolean) => Promise<void> | void;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Buyer HTTP: public read-only status, plus token-protected kill switch. The pause flag lives in ENS, not here. */
export function createBuyerServer(deps: BuyerServerDeps) {
  const log = createLogger('buyer-http');
  const app = new Hono();
  app.use('*', secureHeaders());
  app.use('*', cors({ origin: deps.corsOrigins, allowMethods: ['GET', 'POST'], allowHeaders: ['authorization'] }));
  app.use('/status', ipRateLimit(60, 60_000));
  app.use('/control/*', ipRateLimit(20, 60_000));
  app.get('/health', (c) => c.json({ ok: true }));
  app.get('/ready', async (c) => {
    try {
      await deps.readMandate();
      return c.json({ ok: true });
    } catch (err) {
      log.warn('buyer readiness check failed', { error: describeError(err) });
      return c.json({ ok: false, error: 'mandate unreadable (failing safe)' }, 503);
    }
  });

  app.get('/status', async (c) => {
    const s = await deps.store.get();
    const mandate = await deps.readMandate().catch((e: Error) => ({ error: e.message }));
    return c.json({ mandateName: deps.mandateName, mandate, killed: s.killed, dropped: s.dropped, holdings: s.holdings, recent: [...s.recent].reverse(), llmSpendUsd: s.llmSpendUsd });
  });

  const guarded = (killed: boolean) => async (c: Context) => {
    const token = (c.req.header('authorization') ?? '').replace(/^Bearer /, '');
    if (!same(token, deps.controlToken)) return c.json({ error: 'unauthorized' }, 401);
    await deps.store.update((s) => void (s.killed = killed));
    await Promise.resolve(deps.onKillChange?.(killed)).catch((err) => log.warn('onKillChange callback failed', { error: describeError(err) }));
    return c.json({ killed });
  };
  app.post('/control/kill', guarded(true));
  app.post('/control/resume', guarded(false));
  app.onError((err, c) => {
    log.error('unhandled buyer server error', { error: describeError(err) });
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
}
