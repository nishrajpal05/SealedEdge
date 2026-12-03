import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { createLogger, describeError, type SellerReport } from '@sealededge/core';
import type { MirrorClient } from '@sealededge/hedera';
import { buildReport } from './report';
import type { SellerDirectory } from './sellers';

export interface AppDeps {
  directory: SellerDirectory;
  mirror: MirrorClient;
  corsOrigins: string[];
  cacheTtlMs: number;
  now?: () => number;
}

export function createApp(deps: AppDeps) {
  const log = createLogger('api');
  const now = deps.now ?? Date.now;
  const cache = new Map<string, { at: number; value: SellerReport }>();
  const app = new Hono();

  app.use('*', secureHeaders());
  app.use('*', cors({ origin: deps.corsOrigins, allowMethods: ['GET'] }));
  app.on(['POST', 'PUT', 'PATCH', 'DELETE'], '*', (c) => c.json({ error: 'read-only' }, 405));

  app.get('/health', (c) => c.json({ ok: true, time: now() }));

  app.get('/api/sellers', async (c) => {
    try {
      return c.json(await deps.directory.list());
    } catch (err) {
      log.error('list sellers failed', { error: describeError(err) });
      return c.json({ error: describeError(err) }, 502);
    }
  });

  app.get('/api/sellers/:name/report', async (c) => {
    const name = c.req.param('name').toLowerCase();
    try {
      const hit = cache.get(name);
      if (hit && now() - hit.at < deps.cacheTtlMs) return c.json(hit.value);
      const seller = await deps.directory.resolve(name);
      if (!seller) return c.json({ error: `unknown seller ${name}` }, 404);
      const value = await buildReport(seller, deps.mirror);
      cache.set(name, { at: now(), value });
      return c.json(value);
    } catch (err) {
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
