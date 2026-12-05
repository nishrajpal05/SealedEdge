import type { MiddlewareHandler } from 'hono';
import { FixedWindowLimiter, resolveClientIp } from '@sealededge/core';

/** Fixed-window per-IP limiter. In-memory, so per instance: enough to blunt abuse on a free single-instance host. */
export function rateLimit(opts: { limit: number; windowMs: number; now?: () => number }): MiddlewareHandler {
  const limiter = new FixedWindowLimiter(opts);
  return async (c, next) => {
    const res = limiter.check(resolveClientIp((n) => c.req.header(n)));
    if (!res.allowed) {
      c.header('retry-after', String(res.retryAfterSec));
      return c.json({ error: 'rate limit exceeded' }, 429);
    }
    await next();
  };
}
