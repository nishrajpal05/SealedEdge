import { describe, expect, it } from 'vitest';
import { performanceFromTrades } from './performance';
import { SCORE_WEIGHTS, score, type ScoreInput } from './scoring';
import { enforceMandate } from './mandate';
import { evaluateDrop } from './drop';

const base: ScoreInput = {
  returnPct: 10, band: { maxDrawdownPct: 20, maxPositionPct: 75 }, observedDrawdownPct: 5, observedMaxPositionPct: 50,
  mandateCompliance: 1, preCommitRatio: 1, executionMatchRatio: 1, decisions: 30,
};

describe('score', () => {
  it('weights sum to 1', () => {
    expect(Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });
  it('is 100 for perfect conduct with return equal to the declared risk unit', () => {
    expect(score({ ...base, returnPct: 20 }).total).toBe(100);
  });
  it('is exactly the weighted sum for a mixed case', () => {
    // return 10/20 -> 0.75; drift 1; mandate 0.5; precommit 1; match 1
    const r = score({ ...base, mandateCompliance: 0.5 });
    expect(r.total).toBe(Math.round((0.35 * 0.75 + 0.25 + 0.15 * 0.5 + 0.15 + 0.1) * 100));
  });
  it('punishes drift: at 1.5x the band the drift part is 0.5, at 2x it is 0', () => {
    expect(score({ ...base, observedMaxPositionPct: 112.5 }).parts.drift).toBeCloseTo(0.5);
    expect(score({ ...base, observedDrawdownPct: 40 }).parts.drift).toBe(0);
  });
  it('treats unknown commit/match ratios as zero and no-trade return as neutral', () => {
    const r = score({ ...base, returnPct: null, preCommitRatio: null, executionMatchRatio: null });
    expect(r.parts).toMatchObject({ returnVsBand: 0.5, preCommit: 0, executionMatch: 0 });
  });
  it('flags provisional scores and stays within 0..100', () => {
    expect(score({ ...base, decisions: 3 }).provisional).toBe(true);
    const worst = score({ ...base, returnPct: -500, observedDrawdownPct: 999, observedMaxPositionPct: 999, mandateCompliance: 0, preCommitRatio: 0, executionMatchRatio: 0 });
    expect(worst.total).toBe(0);
  });
  it('is pure', () => {
    expect(score(base)).toEqual(score({ ...base }));
  });
});

describe('performanceFromTrades', () => {
  it('computes return, drawdown and position from trades', () => {
    // capital 20 HBAR. Buy 5 HBAR for 100 units (price 0.05). Then sell 100 units for 4 HBAR (loss 1 HBAR).
    const p = performanceFromTrades(
      [
        { action: 'BUY', hbar: 500_000_000n, units: 100n },
        { action: 'SELL', hbar: 400_000_000n, units: 100n },
      ],
      20,
    );
    expect(p.returnPct).toBeCloseTo(-5);
    expect(p.maxPositionPct).toBeCloseTo(25);
    expect(p.maxDrawdownPct).toBeCloseTo(5);
  });
});

describe('enforceMandate', () => {
  const mandate = { maxPerStrategy: 10, maxDrawdownPct: 15, paused: false };
  const c = { mandate, currentExposureHbar: 4, strategyDrawdownPct: 2, requestedHbar: 8, killed: false };
  it('caps to remaining room', () => expect(enforceMandate(c)).toEqual({ allowedHbar: 6, blockedBy: null }));
  it('blocks on pause, kill, drawdown and full exposure', () => {
    expect(enforceMandate({ ...c, mandate: { ...mandate, paused: true } }).blockedBy).toBe('paused');
    expect(enforceMandate({ ...c, killed: true }).blockedBy).toBe('killed');
    expect(enforceMandate({ ...c, strategyDrawdownPct: 16 }).blockedBy).toBe('drawdown');
    expect(enforceMandate({ ...c, currentExposureHbar: 10 }).blockedBy).toBe('exposure-cap');
  });
  it('shrinks immediately when the owner lowers the cap', () => {
    expect(enforceMandate({ ...c, mandate: { ...mandate, maxPerStrategy: 5 } }).allowedHbar).toBe(1);
  });
});

describe('evaluateDrop', () => {
  it('drops after N consecutive breaches but not after scattered ones', () => {
    expect(evaluateDrop({ breaches: [true, true, false, true, true], preCommitRatio: 1, executions: 5 }).drop).toBe(false);
    const v = evaluateDrop({ breaches: [false, true, true, true], preCommitRatio: 1, executions: 5 });
    expect(v.drop && v.reason).toMatch(/3 consecutive/);
  });
  it('drops on a low pre-commit ratio only once enough executions exist', () => {
    expect(evaluateDrop({ breaches: [], preCommitRatio: 0.5, executions: 2 }).drop).toBe(false);
    expect(evaluateDrop({ breaches: [], preCommitRatio: 0.5, executions: 4 }).drop).toBe(true);
  });
});
