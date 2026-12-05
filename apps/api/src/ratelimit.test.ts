import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { rateLimit } from './ratelimit';

describe('rateLimit', () => {
  it('blocks past the limit per IP and recovers in the next window', async () => {
    let t = 0;
    const app = new Hono();
    app.use('*', rateLimit({ limit: 2, windowMs: 1000, now: () => t }));
    app.get('/', (c) => c.text('ok'));
    const hit = (ip: string) => app.request('/', { headers: { 'x-forwarded-for': ip } });
    expect((await hit('1.1.1.1')).status).toBe(200);
    expect((await hit('1.1.1.1')).status).toBe(200);
    const blocked = await hit('1.1.1.1');
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
    expect((await hit('2.2.2.2')).status).toBe(200);
    t = 1500;
    expect((await hit('1.1.1.1')).status).toBe(200);
  });

  it('ignores client-spoofed leading X-Forwarded-For values when proxy appends peer IP', async () => {
    const app = new Hono();
    app.use('*', rateLimit({ limit: 1, windowMs: 1000 }));
    app.get('/', (c) => c.text('ok'));
    expect((await app.request('/', { headers: { 'x-forwarded-for': '8.8.8.8, 198.51.100.2' } })).status).toBe(200);
    expect((await app.request('/', { headers: { 'x-forwarded-for': '9.9.9.9, 198.51.100.2' } })).status).toBe(429);
  });
});
