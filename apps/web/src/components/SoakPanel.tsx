import { useEffect, useState } from 'react';
import type { SoakStatus as SoakStatusData } from '@sealededge/core/browser';
import { fetchSoakStatus } from '../api';

const REFRESH_MS = 2_000;

function elapsed(startedAt: number | null, updatedAt: number): string {
  if (startedAt === null) return '—';
  const seconds = Math.max(0, Math.floor((updatedAt - startedAt) / 1000));
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}

const label: Record<SoakStatusData['state'], string> = {
  idle: 'Waiting for a run', starting: 'Starting', running: 'Live', verifying: 'Verifying', passed: 'Passed', failed: 'Failed',
};

export function SoakPanel() {
  const [status, setStatus] = useState<SoakStatusData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState(0);

  useEffect(() => {
    let active = true;
    const refresh = () => fetchSoakStatus().then(
      (next) => { if (active) { setStatus(next); setError(null); setUpdatedAt(Date.now()); } },
      (e: Error) => { if (active) setError(e.message); },
    );
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const expected = status?.expectedCycles ?? 0;
  const progress = expected > 0 ? Math.min(100, Math.round((status!.completedCycles / expected) * 100)) : 0;
  const isActive = status?.state === 'starting' || status?.state === 'running' || status?.state === 'verifying';

  if (!status || (status.state === 'idle' && !error)) return null;
  if (error && !status) return null;

  return (
    <section className={`soak-card soak-card--${status?.state ?? 'idle'}`} aria-label="Live soak monitor" aria-live="polite">
      <div className="soak-topline">
        <div>
          <p className="eyebrow">RUN MONITOR <span className="live-dot" /></p>
          <h2>Testnet soak</h2>
        </div>
        <span className={`status-pill status-pill--${status?.state ?? 'idle'}`}>{status ? label[status.state] : 'Connecting'}</span>
      </div>

      {error ? <p className="soak-error" role="status">Live monitor unavailable: {error}. Keep this page open and retrying.</p> : null}
      <div className="soak-stats">
        <div className="soak-progress-copy"><strong>{status?.completedCycles ?? 0}<span> / {expected || '—'}</span></strong><small>seller cycles</small></div>
        <div className="soak-stat"><strong>{status?.driverTrades ?? 0}</strong><small>driver swaps</small></div>
        <div className="soak-stat"><strong>{status ? elapsed(status.startedAt, isActive ? updatedAt : status.updatedAt) : '—'}</strong><small>elapsed</small></div>
      </div>
      <div className="progress-track" role="progressbar" aria-label="Soak progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
        <span style={{ width: `${progress}%` }} />
      </div>

      {status?.latestCycle ? (
        <div className="latest-cycle">
          <span className="cycle-icon">{status.latestCycle.action === 'HOLD' ? '—' : status.latestCycle.action === 'BUY' ? '↗' : '↘'}</span>
          <span><small>Latest seller cycle · #{status.latestCycle.seq}</small><strong>{status.latestCycle.action} <i className={`cycle-state cycle-state--${status.latestCycle.swapStatus}`}>{status.latestCycle.swapStatus}</i></strong></span>
          <span className="momentum">{status.latestCycle.momentumBps === null ? '—' : `${status.latestCycle.momentumBps} bps`}<small>momentum</small></span>
        </div>
      ) : null}
      {status?.error ? <p className="soak-error">{status.error}</p> : null}

      {status?.checks.length ? (
        <details className="soak-details">
          <summary>Verification checks <span>{status.checks.filter((c) => c.passed).length}/{status.checks.length} passed</span></summary>
          <ul className="soak-checks">{status.checks.map((c, i) => <li key={`${c.name}-${i}`}><span className={c.passed ? 'ok' : 'bad'}>{c.passed ? 'PASS' : 'FAIL'}</span><span>{c.name}</span>{c.detail ? <small>{c.detail}</small> : null}</li>)}</ul>
        </details>
      ) : null}

      <details className="soak-details" open={isActive}>
        <summary>Live activity <span>{status?.events.length ?? 0} events</span></summary>
        {status?.events.length ? (
          <ol className="soak-events">{[...status.events].reverse().slice(0, 8).map((event, i) => (
            <li key={`${event.at}-${i}`}><time>{new Date(event.at).toLocaleTimeString()}</time><span className={`event-mark event-mark--${event.level}`} />{event.message}</li>
          ))}</ol>
        ) : <p className="soak-empty">{status?.state === 'idle' ? 'Start pnpm soak in another terminal to stream its progress here.' : 'Waiting for the first run event…'}</p>}
      </details>
      <p className="soak-foot">Status refreshes every 2 seconds · testnet activity</p>
    </section>
  );
}
