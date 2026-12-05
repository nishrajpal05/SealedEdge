import { z } from 'zod';
import type { Decision, Snapshot, StrategySpec } from '@sealededge/core';
import type { Strategy } from './types';

export const MomentumParams = z
  .object({
    fastWindow: z.number().int().min(1),
    slowWindow: z.number().int().min(2),
    /** Enter when (fast SMA - slow SMA) / slow SMA, in basis points, is at least this. */
    entryBps: z.number().positive(),
    /** Exit when the same measure is at most minus this. */
    exitBps: z.number().positive(),
    /** HBAR that is never spent on trades, kept for fees. */
    minHbarReserve: z.number().nonnegative(),
  })
  .strict()
  .refine((p) => p.fastWindow < p.slowWindow, 'fastWindow must be smaller than slowWindow');
export type MomentumParams = z.infer<typeof MomentumParams>;

const TINYBAR = 100_000_000;
const round = (n: number, dp = 8) => Number(n.toFixed(dp));
const sma = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function hold(reason: string, metrics: Record<string, number> = {}): Decision {
  return { v: 1, action: 'HOLD', sizeIn: '0', inAsset: 'NONE', reason, metrics };
}

export const momentum: Strategy = {
  type: 'momentum',

  lookback: (spec) => MomentumParams.parse(spec.params).slowWindow,

  decide(snapshot: Snapshot, spec: StrategySpec): Decision {
    const p = MomentumParams.parse(spec.params);
    const prices = snapshot.prices;
    if (prices.length < p.slowWindow) return hold('warmup', { samples: prices.length });

    const fast = sma(prices.slice(-p.fastWindow));
    const slow = sma(prices.slice(-p.slowWindow));
    const price = prices[prices.length - 1]!;
    const momentumBps = round(((fast - slow) / slow) * 10_000, 4);
    const metrics = { momentumBps, fast: round(fast), slow: round(slow), price: round(price) };

    const heldUnits = BigInt(snapshot.position.assetUnits);
    const heldTokens = Number(heldUnits) / 10 ** spec.pair.assetDecimals;
    const heldHbar = heldTokens * price;

    if (momentumBps >= p.entryBps) {
      const capHbar = (spec.sizing.capitalHbar * spec.band.maxPositionPct) / 100;
      if (heldHbar + spec.sizing.hbarPerTrade > capHbar) return hold('buy-blocked-position-cap', metrics);
      const sizeTinybar = BigInt(Math.round(spec.sizing.hbarPerTrade * TINYBAR));
      const reserve = BigInt(Math.round(p.minHbarReserve * TINYBAR));
      if (BigInt(snapshot.position.hbarTinybar) < sizeTinybar + reserve) return hold('buy-blocked-balance', metrics);
      return { v: 1, action: 'BUY', sizeIn: sizeTinybar.toString(), inAsset: 'HBAR', reason: 'signal-buy', metrics };
    }

    if (momentumBps <= -p.exitBps && heldUnits > 0n) {
      return { v: 1, action: 'SELL', sizeIn: heldUnits.toString(), inAsset: snapshot.assetTokenId, reason: 'signal-sell', metrics };
    }
    return hold('no-signal', metrics);
  },
};
