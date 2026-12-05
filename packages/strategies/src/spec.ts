import { StrategySpec, hashOf } from '@sealededge/core';
import { MomentumParams } from './momentum';
import { MeanReversionParams } from './meanReversion';

export function parseSpec(raw: unknown): StrategySpec {
  const spec = StrategySpec.parse(raw);
  if (spec.type === 'momentum') MomentumParams.parse(spec.params);
  else MeanReversionParams.parse(spec.params);
  return spec;
}


export function specHash(spec: StrategySpec): string {
  return hashOf(spec);
}

export interface PairChoice {
  poolContractId: string;
  whbarTokenId: string;
  assetTokenId: string;
  assetSymbol: string;
  assetDecimals: number;
}


export function defaultMomentumSpec(pair: PairChoice): StrategySpec {
  return parseSpec({
    v: 1,
    name: 'momentum',
    type: 'momentum',
    pair: { venue: 'saucerswap-v1', ...pair },
    params: { fastWindow: 3, slowWindow: 8, entryBps: 10, exitBps: 10, minHbarReserve: 5 },
    sizing: { type: 'fixed-hbar', hbarPerTrade: 5, capitalHbar: 20 },
    intervalSec: 60,
    band: { maxDrawdownPct: 20, maxPositionPct: 75 },
  });
}

export function defaultMeanReversionSpec(pair: PairChoice): StrategySpec {
  return parseSpec({ v: 1, name: 'meanrev', type: 'mean-reversion', pair: { venue: 'saucerswap-v1', ...pair }, params: { window: 8, entryBps: 12, exitBps: 5, minHbarReserve: 5 }, sizing: { type: 'fixed-hbar', hbarPerTrade: 5, capitalHbar: 20 }, intervalSec: 60, band: { maxDrawdownPct: 20, maxPositionPct: 75 } });
}