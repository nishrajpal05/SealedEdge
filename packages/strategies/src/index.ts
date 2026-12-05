import type { StrategySpec } from '@sealededge/core';
import { momentum } from './momentum';
import { meanReversion } from './meanReversion';
import type { Strategy } from './types';

export * from './types';
export * from './spec';
export { momentum, MomentumParams } from './momentum';
export { meanReversion, MeanReversionParams } from './meanReversion';
export * from './replay';

export function getStrategy(type: StrategySpec['type']): Strategy {
  return type === 'momentum' ? momentum : meanReversion;
}
