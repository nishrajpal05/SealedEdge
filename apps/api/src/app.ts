import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { createLogger, describeError, SoakStatus, type SellerReport, type SoakStatus as SoakStatusType } from '@sealededge/core';
import type { MirrorClient } from '@sealededge/hedera';
import { buildMarket, buildReplay } from './market';
import { rateLimit } from './ratelimit';
import { buildReport } from './report';
import type { SellerDirectory } from './sellers';

export interface AppDeps {
  directory: SellerDirectory;
  mirror: MirrorClient;
  corsOrigins: string[];
  cacheTtlMs: number;
  allowLocalEndpoints?: boolean;
  rateLimitPerMin?: number;
  getSoakStatus?: () => Promise<SoakStatusType>;
  checkReady?: () => Promise<{ ok: boolean; details?: Record<string, string> }>;
  now?: () => number;
}

export function createApp(deps: AppDeps) {
  const log = createLogger('api');
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; value: SellerReport }>();
  const generic = new Map<string, { at: number; value: unknown }>();
  const app = new Hono();

  app.use('*', secureHeaders());
  app.use('*', cors({ origin: deps.corsOrigins, allowMethods: ['GET'] }));
  app.use('/api/*', rateLimit({ limit: deps.rateLimitPerMin ?? 120, windowMs: 60_000, now }));
  // Public API is strictly read-only.
  app.on(['POST', 'PUT', 'PATCH', 'DELETE'], '*', (c) => c.json({ error: 'read-only' }, 405));

  app.get('/health', (c) => c.json({ ok: true, time: now() }));
  app.get('/ready', async (c) => {
    try {
      if (deps.checkReady) {
        const res = await deps.checkReady();
        return c.json({ ...res, time: now() }, res.ok ? 200 : 503);
      }
      const sellers = await deps.directory.list();
      return c.json({ ok: true, sellers: sellers.length, time: now() });
    } catch (err) {
      log.warn('readiness check failed', { error: describeError(err) });
      return c.json({ ok: false, error: describeError(err), time: now() }, 503);
    }
  });

  app.get('/api/soak', async (c) => {
    try {
      const value = deps.getSoakStatus ? await deps.getSoakStatus() : SoakStatus.parse({
        state: 'idle', startedAt: null, updatedAt: now(), durationMinutes: null, expectedCycles: null,
        completedCycles: 0, driverCycles: 0, driverTrades: 0, latestCycle: null, events: [], checks: [], error: null,
      });
      return c.json(SoakStatus.parse(value));
    } catch (err) {
      log.error('soak status failed', { error: describeError(err) });
      return c.json({ error: 'soak status is temporarily unavailable' }, 503);
    }
  });

  app.get('/api/sellers', async (c) => {
    try {
      return c.json(await deps.directory.list());
    } catch (err) {
      log.error('list sellers failed', { error: describeError(err) });
      return c.json({ error: describeError(err) }, 502);
    }
  });

  const cached = async <T>(key: string, produce: () => Promise<T>): Promise<T> => {
    const hit = generic.get(key);
    if (hit && now() - hit.at < deps.cacheTtlMs) return hit.value as T;
    try {
      const value = await produce();
      generic.set(key, { at: now(), value });
      return value;
    } catch (err) {
      if (hit) {
        log.warn('serving stale cached response after upstream error', { key, error: describeError(err) });
        return hit.value as T;
      }
      throw err;
    }
  };

  app.get('/api/market', async (c) => {
    try {
      return c.json(await cached('market', async () => buildMarket(await deps.directory.list(), (n) => deps.directory.resolve(n), deps.mirror)));
    } catch (err) {
      log.error('market failed', { error: describeError(err) });
      return c.json({ error: describeError(err) }, 502);
    }
  });

  app.get('/api/sellers/:name/replay', async (c) => {
    const name = c.req.param('name').toLowerCase();
    try {
      const seller = await deps.directory.resolve(name);
      if (!seller) return c.json({ error: `unknown seller ${name}` }, 404);
      return c.json(await cached(`replay:${name}`, () => buildReplay(seller, deps.mirror, deps.allowLocalEndpoints ?? false)));
    } catch (err) {
      log.error('replay failed', { name, error: describeError(err) });
      return c.json({ error: describeError(err) }, 502);
    }
  });

  app.get('/api/sellers/:name/report', async (c) => {
    const name = c.req.param('name').toLowerCase();
    const hit = cache.get(name);
    if (hit && now() - hit.at < deps.cacheTtlMs) return c.json(hit.value);
    try {
      const seller = await deps.directory.resolve(name);
      if (!seller) return c.json({ error: `unknown seller ${name}` }, 404);
      const value = await buildReport(seller, deps.mirror);
      cache.set(name, { at: now(), value });
      return c.json(value);
    } catch (err) {
      if (hit) {
        log.warn('serving stale report after upstream error', { name, error: describeError(err) });
        return c.json(hit.value);
      }
      log.error('report failed', { name, error: describeError(err) });
      return c.json({ error: describeError(err) }, 502);
    }
  });

  app.onError((err, c) => {
    log.error('unhandled', { error: describeError(err) });
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
}
