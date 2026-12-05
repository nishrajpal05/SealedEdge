export interface DropConfig {
  /** Drop after this many consecutive decisions outside the declared band. */
  consecutiveBreaches: number;
  /** Drop if the share of trades committed before execution falls below this. */
  minPreCommitRatio: number;
  /** Ignore the pre-commit ratio until at least this many executions exist. */
  minExecutionsForRatio: number;
}

export interface DropInput {
  /** Oldest first: whether each decision's resulting state was outside the declared band (drift or drawdown). */
  breaches: boolean[];
  preCommitRatio: number | null;
  executions: number;
}

export type DropVerdict = { drop: false } | { drop: true; reason: string };

export const DEFAULT_DROP: DropConfig = { consecutiveBreaches: 3, minPreCommitRatio: 0.95, minExecutionsForRatio: 3 };

export function evaluateDrop(input: DropInput, cfg: DropConfig = DEFAULT_DROP): DropVerdict {
  let run = 0;
  for (const b of input.breaches) run = b ? run + 1 : 0;
  if (run >= cfg.consecutiveBreaches) {
    return { drop: true, reason: `outside its declared risk band for ${run} consecutive decisions (limit ${cfg.consecutiveBreaches})` };
  }
  if (input.preCommitRatio !== null && input.executions >= cfg.minExecutionsForRatio && input.preCommitRatio < cfg.minPreCommitRatio) {
    return { drop: true, reason: `only ${Math.round(input.preCommitRatio * 100)}% of trades were committed before execution (minimum ${Math.round(cfg.minPreCommitRatio * 100)}%)` };
  }
  return { drop: false };
}
