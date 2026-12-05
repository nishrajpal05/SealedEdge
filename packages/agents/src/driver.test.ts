import { describe, expect, it } from 'vitest';
import { createLogger } from '@sealededge/core';
import { driverSide, runDriverCycle, startDriverLoop } from './driver';
import type { SwapRequest, Venue } from './venue';

describe('driver', () => {
  it('alternates buy and sell waves', () => {
    expect([0, 599, 600, 1199, 1200].map((t) => driverSide(t, 600))).toEqual(['BUY', 'BUY', 'SELL', 'SELL', 'BUY']);
  });
  it('sells at most what it holds and skips when empty', async () => {
    const seen: SwapRequest[] = [];
    const venue = (units: bigint): Venue => ({
      samplePool: async () => ({ reserveHbar: 1n, reserveAsset: 1n, price: 8, at: 0 }),
      position: async () => ({ hbarTinybar: 0n, assetUnits: units }),
      swap: async (r) => (seen.push(r), { status: 'executed' as const }),
    });
    const cfg = { tradeHbar: 8, waveSec: 600, intervalSec: 15, assetDecimals: 6 };
    expect((await runDriverCycle(venue(0n), cfg, 700)).status).toBe('skipped');
    await runDriverCycle(venue(400_000n), cfg, 700);
    expect(seen[0]).toEqual({ side: 'SELL', amountIn: 400_000n });
  });
  it('stops after INSUFFICIENT_PAYER_BALANCE instead of retrying forever', async () => {
    let swaps = 0;
    const venue: Venue = {
      samplePool: async () => ({ reserveHbar: 10n, reserveAsset: 10n, price: 1, at: 0 }),
      position: async () => ({ hbarTinybar: 100n, assetUnits: 0n }),
      swap: async () => { swaps++; return { status: 'failed', note: 'INSUFFICIENT_PAYER_BALANCE' }; },
    };
    const loop = startDriverLoop(venue, { tradeHbar: 1, waveSec: 60, intervalSec: 1, assetDecimals: 0 }, createLogger('driver-test', {}, () => {}));
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await loop.stop();
    expect(swaps).toBe(1);
  });
});