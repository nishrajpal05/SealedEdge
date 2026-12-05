import { describe, expect, it } from 'vitest';
import { createLogger } from '@sealededge/core';
import { CircuitBreakerVenue, type Venue } from './venue';

describe('CircuitBreakerVenue', () => {
  it('pauses a side after three consecutive failed swaps and leaves the other side available', async () => {
    let calls = 0;
    const inner: Venue = {
      samplePool: async () => ({ reserveHbar: 10n, reserveAsset: 10n, price: 1, at: 0 }),
      position: async () => ({ hbarTinybar: 10n, assetUnits: 10n }),
      swap: async () => { calls++; return { status: 'failed', note: 'rpc down' }; },
    };
    const breaker = new CircuitBreakerVenue(inner, createLogger('test', {}, () => {}));
    for (let i = 0; i < 3; i++) await breaker.swap({ side: 'BUY', amountIn: 1n });
    expect(breaker.trippedSides).toEqual(['BUY']);
    expect((await breaker.swap({ side: 'BUY', amountIn: 1n })).status).toBe('skipped');
    expect(calls).toBe(3);
    expect((await breaker.swap({ side: 'SELL', amountIn: 1n })).status).toBe('failed');
  });
});