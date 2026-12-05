import type { MiddlewareHandler } from 'hono';
import { FixedWindowLimiter, resolveClientIp } from '@sealededge/core';

/** Per-IP Hono rate limiter shared by seller and buyer HTTP servers. */
export function ipRateLimit(limit: number, windowMs = 60_000, now?: () => number): MiddlewareHandler {
  const limiter = new FixedWindowLimiter({ limit, windowMs, ...(now ? { now } : {}) });
  return async (c, next) => {
    const res = limiter.check(resolveClientIp((n) => c.req.header(n)));
    if (!res.allowed) {
      c.header('retry-after', String(res.retryAfterSec));
      return c.json({ error: 'rate limit exceeded' }, 429);
    }
    await next();
  };
}
