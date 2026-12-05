/**
 * Resolves caller IP for rate limiting without trusting a client-forged first X-Forwarded-For hop.
 * Edge proxies (Cloudflare/Fly/Vercel/Render) set dedicated single-IP headers or append the peer IP on the right.
 */
export function resolveClientIp(getHeader: (name: string) => string | undefined): string {
  const edge =
    getHeader('cf-connecting-ip')?.trim() ??
    getHeader('fly-client-ip')?.trim() ??
    getHeader('x-vercel-forwarded-for')?.split(',')[0]?.trim() ??
    getHeader('x-real-ip')?.trim();
  if (edge) return edge;
  const xff = getHeader('x-forwarded-for');
  if (xff) {
    const hops = xff.split(',').map((s) => s.trim()).filter(Boolean);
    const rightmost = hops[hops.length - 1];
    if (rightmost) return rightmost;
  }
  return 'local';
}

/** Fixed-window per-key rate limiter, dependency-free so API, seller, and buyer HTTP servers can share it. */
export class FixedWindowLimiter {
  private readonly hits = new Map<string, { windowStart: number; count: number }>();
  private readonly now: () => number;

  constructor(private readonly opts: { limit: number; windowMs: number; now?: () => number }) {
    this.now = opts.now ?? Date.now;
  }

  check(key: string): { allowed: true } | { allowed: false; retryAfterSec: number } {
    const t = this.now();
    const cur = this.hits.get(key);
    if (!cur || t - cur.windowStart >= this.opts.windowMs) {
      this.hits.set(key, { windowStart: t, count: 1 });
    } else if (++cur.count > this.opts.limit) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((cur.windowStart + this.opts.windowMs - t) / 1000)) };
    }
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) {
        if (t - v.windowStart >= this.opts.windowMs) this.hits.delete(k);
      }
    }
    return { allowed: true };
  }
}
