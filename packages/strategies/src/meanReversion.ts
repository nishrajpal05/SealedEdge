import { z } from 'zod';
import type { Decision, Snapshot, StrategySpec } from '@sealededge/core';
import type { Strategy } from './types';

export const MeanReversionParams = z
  .object({
    window: z.number().int().min(3),
    /** Buy when price is at least this many bps BELOW its moving average. */
    entryBps: z.number().positive(),
    /** Sell when price is at least this many bps ABOVE its moving average (or back at it). */
    exitBps: z.number().nonnegative(),
    minHbarReserve: z.number().nonnegative(),
  })
  .strict();
export type MeanReversionParams = z.infer<typeof MeanReversionParams>;

const TINYBAR = 100_000_000;
const round = (n: number, dp = 8) => Number(n.toFixed(dp));

function hold(reason: string, metrics: Record<string, number> = {}): Decision {
  return { v: 1, action: 'HOLD', sizeIn: '0', inAsset: 'NONE', reason, metrics };
}

export const meanReversion: Strategy = {
  type: 'mean-reversion',
  lookback: (spec) => MeanReversionParams.parse(spec.params).window,

  decide(snapshot: Snapshot, spec: StrategySpec): Decision {
    const p = MeanReversionParams.parse(spec.params);
    const prices = snapshot.prices;
    if (prices.length < p.window) return hold('warmup', { samples: prices.length });

    const win = prices.slice(-p.window);
    const mean = win.reduce((a, b) => a + b, 0) / win.length;
    const price = prices[prices.length - 1]!;
    const deviationBps = round(((price - mean) / mean) * 10_000, 4);
    const metrics = { deviationBps, mean: round(mean), price: round(price) };

    const heldUnits = BigInt(snapshot.position.assetUnits);
    const heldHbar = (Number(heldUnits) / 10 ** spec.pair.assetDecimals) * price;

    if (deviationBps <= -p.entryBps) {
      const capHbar = (spec.sizing.capitalHbar * spec.band.maxPositionPct) / 100;
      if (heldHbar + spec.sizing.hbarPerTrade > capHbar) return hold('buy-blocked-position-cap', metrics);
      const size = BigInt(Math.round(spec.sizing.hbarPerTrade * TINYBAR));
      if (BigInt(snapshot.position.hbarTinybar) < size + BigInt(Math.round(p.minHbarReserve * TINYBAR))) return hold('buy-blocked-balance', metrics);
      return { v: 1, action: 'BUY', sizeIn: size.toString(), inAsset: 'HBAR', reason: 'signal-buy-below-mean', metrics };
    }
    if (deviationBps >= p.exitBps && heldUnits > 0n) {
      return { v: 1, action: 'SELL', sizeIn: heldUnits.toString(), inAsset: snapshot.assetTokenId, reason: 'signal-sell-above-mean', metrics };
    }
    return hold('no-signal', metrics);
  },
};
