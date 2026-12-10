import { SCORE_WEIGHTS, type ReportAnalysis } from '@sealededge/core/browser';

const LABELS: { key: keyof typeof SCORE_WEIGHTS; title: string; hint: string }[] = [
  { key: 'returnVsBand', title: 'Return vs. risk band', hint: 'Realized return scaled against declared max drawdown' },
  { key: 'drift', title: 'Band discipline', hint: 'Stays inside declared drawdown & position ceilings' },
  { key: 'mandate', title: 'Mandate fit', hint: 'Trades within buyer per-strategy HBAR cap' },
  { key: 'preCommit', title: 'Pre-commit ordering', hint: 'HCS consensus timestamp strictly before swap execution' },
  { key: 'executionMatch', title: 'On-chain match', hint: 'Mirror Node balance deltas match claimed fill' },
];

export function ScoreBreakdown({ analysis }: { analysis: ReportAnalysis }) {
  const { score, returnPct, maxDrawdownPct, maxPositionPct, band } = analysis;
  const bandOk = maxDrawdownPct <= band.maxDrawdownPct && maxPositionPct <= band.maxPositionPct + 0.05;

  return (
    <section className="panel" aria-label="Trust score breakdown">
      <div className="panel-head">
        <div>
          <h2 className="h2">Verified trust score</h2>
          <p className="muted small">
            Weighted 0–100 from on-chain facts ·{' '}
            {returnPct === null ? 'no closed return yet' : `return ${returnPct >= 0 ? '+' : ''}${returnPct.toFixed(2)}%`} ·{' '}
            max drawdown {maxDrawdownPct.toFixed(2)}% / {band.maxDrawdownPct}% band ·{' '}
            peak position {maxPositionPct.toFixed(1)}% / {band.maxPositionPct}% band{' '}
            <span className={bandOk ? 'ok' : 'bad'}>({bandOk ? 'within band' : 'band breached'})</span>
          </p>
        </div>
        <div className="score-pill" title={score.provisional ? 'Provisional until 10 decisions are sealed' : 'Verified score'}>
          <strong>{score.total}</strong>
          <span>/100{score.provisional ? ' prov.' : ''}</span>
        </div>
      </div>

      <ul className="score-bars">
        {LABELS.map(({ key, title, hint }) => {
          const val = Math.round(score.parts[key] * 100);
          const weight = Math.round(SCORE_WEIGHTS[key] * 100);
          const tone = val >= 80 ? 'ok' : val >= 50 ? 'accent' : 'bad';
          return (
            <li key={key} title={hint}>
              <div className="score-bar-meta">
                <span>{title} <small className="muted">({weight}%)</small></span>
                <span className="mono">{val}%</span>
              </div>
              <div className="score-track" role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={val}>
                <span className={`score-fill score-fill--${tone}`} style={{ width: `${val}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
