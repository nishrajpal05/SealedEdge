import type { Decision, Snapshot, StrategySpec } from '@sealededge/core';


export interface Strategy {
  readonly type: StrategySpec['type'];

  lookback(spec: StrategySpec): number;
  decide(snapshot: Snapshot, spec: StrategySpec): Decision;
}
