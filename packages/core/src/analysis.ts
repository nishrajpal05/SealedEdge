import { performanceSeries, type Trade } from './performance';
import { score, type ScoreResult } from './scoring';
import { verifySeller, type VerifyInput, type VerifyOutput } from './verify';

export interface AnalysisConfig {
  capitalHbar: number;
  band: { maxDrawdownPct: number; maxPositionPct: number };
  /** ENS seal (expected specHash). */
  sealHash: string | null;
  /** Buyer's per-strategy HBAR cap, if any; trades above it count against mandate compliance. */
  mandateCapHbar?: number;
}

export interface SellerAnalysis {
  verify: VerifyOutput;
  score: ScoreResult;
  returnPct: number | null;
  drawdownPct: number;
  maxDrawdownPct: number;
  maxPositionPct: number;
  /** One flag per executed trade: state after it is outside the declared band. Oldest first. */
  breaches: boolean[];
  sealMismatch: boolean;
  lastSeq: number;
}

const TINYBAR = 1e8;

/** Single source of truth for "how is this seller doing", shared by the buyer and the public leaderboard. */
export function analyzeSeller(input: VerifyInput, cfg: AnalysisConfig): SellerAnalysis {
  const verify = verifySeller(input);
  const trades: Trade[] = [];
  let fitting = 0;
  for (const c of verify.cycles) {
    if (c.status !== 'verified') continue;
    const p = input.postTrades.find((x) => x.msg.seq === c.seq)?.msg;
    if (!p || p.status !== 'executed' || p.amountIn === undefined || p.amountOut === undefined) continue;
    const buy = p.action === 'BUY';
    const hbar = BigInt(buy ? p.amountIn : p.amountOut);
    trades.push({ action: p.action as 'BUY' | 'SELL', hbar, units: BigInt(buy ? p.amountOut : p.amountIn) });
    if (!buy || cfg.mandateCapHbar === undefined || Number(hbar) <= cfg.mandateCapHbar * TINYBAR) fitting++;
  }
  const series = performanceSeries(trades, cfg.capitalHbar);
  const last = series[series.length - 1];
  const maxDrawdownPct = Math.max(0, ...series.map((p) => p.drawdownPct));
  const maxPositionPct = Math.max(0, ...series.map((p) => p.positionPct));
  const sealMismatch = cfg.sealHash !== null && verify.summary.specHashes.some((h) => h !== cfg.sealHash);
  return {
    verify,
    score: score({
      returnPct: last ? last.returnPct : null,
      band: cfg.band,
      observedDrawdownPct: maxDrawdownPct,
      observedMaxPositionPct: maxPositionPct,
      mandateCompliance: trades.length ? fitting / trades.length : 1,
      preCommitRatio: verify.summary.preCommitRatio,
      executionMatchRatio: verify.summary.executionMatchRatio,
      decisions: verify.summary.cycles,
    }),
    returnPct: last ? last.returnPct : null,
    drawdownPct: last?.drawdownPct ?? 0,
    maxDrawdownPct,
    maxPositionPct,
    breaches: series.map((p) => p.drawdownPct > cfg.band.maxDrawdownPct || p.positionPct > cfg.band.maxPositionPct),
    sealMismatch,
    lastSeq: Math.max(0, ...input.commits.map((c) => c.msg.seq)),
  };
}
