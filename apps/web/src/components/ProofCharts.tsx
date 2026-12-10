import type { CycleVerdict, ReportAnalysis } from '@sealededge/core/browser';

interface LeadPoint {
  seq: number;
  action: 'BUY' | 'SELL' | 'HOLD' | null;
  sec: number;
  ok: boolean;
}

function extractLeads(cycles: CycleVerdict[]): LeadPoint[] {
  return cycles
    .filter((c): c is CycleVerdict & { leadNanos: string } => c.leadNanos !== null)
    .map((c) => {
      const sec = Number(BigInt(c.leadNanos) / 1_000_000n) / 1000;
      return { seq: c.seq, action: c.action, sec, ok: sec > 0 && c.checks.committedBeforeExecuted === true };
    });
}

export function ProofCharts({ cycles, analysis }: { cycles: CycleVerdict[]; analysis?: ReportAnalysis }) {
  const leads = extractLeads(cycles);
  const series = analysis?.series ?? [];
  if (leads.length === 0 && series.length === 0) return null;

  const maxAbsLead = Math.max(1, ...leads.map((l) => Math.abs(l.sec)));
  const minRet = Math.min(0, ...series.map((p) => p.returnPct));
  const maxRet = Math.max(0.5, ...series.map((p) => p.returnPct));
  const retSpan = Math.max(0.5, maxRet - minRet);

  return (
    <section className="panel charts-grid" aria-label="Verification and performance charts">
      {leads.length > 0 ? (
        <div className="chart-card">
          <div className="chart-head">
            <h2 className="h2">Commit → Execution Lead Time</h2>
            <span className="muted small">Hedera consensus before swap</span>
          </div>
          <svg className="chart-svg" viewBox="0 0 360 130" role="img" aria-label="Commit before execution lead time per trade">
            <line x1="28" y1="92" x2="348" y2="92" className="chart-axis" />
            <text x="4" y="95" className="chart-label">0s</text>
            <text x="4" y="20" className="chart-label">+{maxAbsLead.toFixed(1)}s</text>
            {leads.map((l, idx) => {
              const step = Math.min(44, 300 / Math.max(1, leads.length));
              const x = 42 + idx * step;
              const h = Math.max(6, (Math.abs(l.sec) / maxAbsLead) * 68);
              const y = l.sec >= 0 ? 92 - h : 92;
              return (
                <g key={l.seq}>
                  <title>{`#${l.seq} ${l.action ?? ''}: ${l.sec >= 0 ? '+' : ''}${l.sec.toFixed(2)}s`}</title>
                  <rect x={x} y={y} width={Math.max(10, step * 0.56)} height={h} rx={3} className={l.ok ? 'chart-bar-ok' : 'chart-bar-bad'} />
                  <text x={x + Math.max(5, step * 0.28)} y={114} textAnchor="middle" className="chart-label">#{l.seq}</text>
                  <text x={x + Math.max(5, step * 0.28)} y={l.sec >= 0 ? Math.max(12, y - 4) : y + h + 10} textAnchor="middle" className="chart-val">
                    {l.sec >= 0 ? `+${l.sec.toFixed(1)}s` : `${l.sec.toFixed(1)}s`}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      ) : null}

      {series.length > 0 && analysis ? (
        <div className="chart-card">
          <div className="chart-head">
            <h2 className="h2">Mark-to-Market Return &amp; Exposure</h2>
            <span className="muted small">Band: max {analysis.band.maxDrawdownPct}% DD · {analysis.band.maxPositionPct}% pos</span>
          </div>
          <svg className="chart-svg" viewBox="0 0 360 130" role="img" aria-label="Equity return and position exposure across executed trades">
            {(() => {
              const xOf = (i: number) => (series.length === 1 ? 180 : 32 + (i / (series.length - 1)) * 310);
              const yRet = (r: number) => 86 - ((r - minRet) / retSpan) * 62;
              const zeroY = yRet(0);
              const pts = series.map((p, i) => `${xOf(i)},${yRet(p.returnPct)}`).join(' ');
              return (
                <>
                  <line x1="28" y1={zeroY} x2="348" y2={zeroY} className="chart-axis" />
                  <text x="4" y={zeroY + 3} className="chart-label">0%</text>
                  {series.map((p, i) => {
                    const barH = Math.min(26, (p.positionPct / 100) * 26);
                    return (
                      <rect
                        key={`pos-${i}`}
                        x={xOf(i) - 5}
                        y={118 - barH}
                        width={10}
                        height={barH}
                        rx={2}
                        className={p.positionPct > analysis.band.maxPositionPct + 0.05 ? 'chart-bar-bad' : 'chart-bar-muted'}
                      >
                        <title>{`Trade ${i + 1}: position ${p.positionPct.toFixed(1)}%, return ${p.returnPct.toFixed(2)}%`}</title>
                      </rect>
                    );
                  })}
                  {series.length > 1 ? <polyline fill="none" points={pts} className="chart-line" /> : null}
                  {series.map((p, i) => (
                    <circle key={`pt-${i}`} cx={xOf(i)} cy={yRet(p.returnPct)} r={3.5} className={p.returnPct >= 0 ? 'chart-dot-ok' : 'chart-dot-accent'}>
                      <title>{`Trade ${i + 1}: return ${p.returnPct.toFixed(2)}%, drawdown ${p.drawdownPct.toFixed(2)}%`}</title>
                    </circle>
                  ))}
                  <text x="348" y="16" textAnchor="end" className="chart-val">
                    {analysis.returnPct !== null ? `${analysis.returnPct >= 0 ? '+' : ''}${analysis.returnPct.toFixed(2)}%` : '0%'}
                  </text>
                </>
              );
            })()}
          </svg>
        </div>
      ) : null}
    </section>
  );
}
