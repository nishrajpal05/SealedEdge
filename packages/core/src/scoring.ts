/** Weights of the 0-100 seller score. They sum to 1. */
export const SCORE_WEIGHTS = { returnVsBand: 0.35, drift: 0.25, mandate: 0.15, preCommit: 0.15, executionMatch: 0.1 } as const;

export interface ScoreInput {
  /** Live return in % (null when there are no trades yet). */
  returnPct: number | null;
  band: { maxDrawdownPct: number; maxPositionPct: number };
  observedDrawdownPct: number;
  observedMaxPositionPct: number;
  /** Share of this seller's decisions that fit the buyer's mandate, 0..1. */
  mandateCompliance: number;
  /** Share of executed trades committed before execution, 0..1 (null = no executions). */
  preCommitRatio: number | null;
  /** Share of executions matching the chain, 0..1 (null = no executions). */
  executionMatchRatio: number | null;
  decisions: number;
}

export interface ScoreResult {
  total: number;
  parts: Record<keyof typeof SCORE_WEIGHTS, number>;
  /** True while there are too few decisions for the score to be meaningful. */
  provisional: boolean;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const MIN_DECISIONS_FOR_FINAL_SCORE = 10;

/**
 * Pure scoring function.
 * - returnVsBand: return measured in units of the declared max drawdown; +1 unit = full marks, -1 unit = zero, no trades = neutral 0.5.
 * - drift: 1 while observed drawdown and position stay inside the declared band, falling linearly to 0 at 2x the band.
 * - mandate, preCommit, executionMatch: ratios used directly (unknown preCommit / match count as 0).
 */
export function score(i: ScoreInput): ScoreResult {
  const unit = i.band.maxDrawdownPct > 0 ? i.band.maxDrawdownPct : 1;
  const parts = {
    returnVsBand: i.returnPct === null ? 0.5 : clamp01(0.5 + 0.5 * Math.max(-1, Math.min(1, i.returnPct / unit))),
    drift: (() => {
      const ddRatio = i.band.maxDrawdownPct > 0 ? i.observedDrawdownPct / i.band.maxDrawdownPct : i.observedDrawdownPct > 0 ? 2 : 0;
      const posRatio = i.band.maxPositionPct > 0 ? i.observedMaxPositionPct / i.band.maxPositionPct : i.observedMaxPositionPct > 0 ? 2 : 0;
      const worst = Math.max(ddRatio, posRatio);
      return worst <= 1 ? 1 : clamp01(2 - worst);
    })(),
    mandate: clamp01(i.mandateCompliance),
    preCommit: clamp01(i.preCommitRatio ?? 0),
    executionMatch: clamp01(i.executionMatchRatio ?? 0),
  };
  const total = Object.entries(SCORE_WEIGHTS).reduce((sum, [k, w]) => sum + w * parts[k as keyof typeof parts], 0);
  return {
    total: Math.round(total * 100),
    parts: parts as ScoreResult['parts'],
    provisional: i.decisions < MIN_DECISIONS_FOR_FINAL_SCORE,
  };
}
