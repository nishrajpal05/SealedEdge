import { useCallback, useEffect, useState } from 'react';
import { buyerBase, fetchBuyer, setKill, type BuyerStatus } from '../api';
import { savePaused, saveMandate } from '../ensWrite';

const POLL_MS = 10_000;

export function Console() {
  const [status, setStatus] = useState<BuyerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [form, setForm] = useState({ maxPerStrategy: '', maxDrawdownPct: '' });

  const load = useCallback(
    () => fetchBuyer().then((s) => { setStatus(s); setError(null); }, (e: Error) => setError(`Buyer not reachable at ${buyerBase}: ${e.message}`)),
    [],
  );
  useEffect(() => {
    void load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const mandate = status && 'maxPerStrategy' in status.mandate ? status.mandate : null;
  const insecureRemoteKill = (() => {
    try {
      const u = new URL(buyerBase, window.location.href);
      return u.protocol === 'http:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1';
    } catch {
      return false;
    }
  })();
  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    setNote(null);
    try {
      await fn();
      setNote(`${label}: done. The buyer reads ENS every cycle, so it applies within one cycle.`);
      await load();
    } catch (e) {
      setNote(`${label} failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  if (!status) return <main className="page"><a href="#/">← Market</a><p className={error ? 'bad' : 'muted'}>{error ?? 'Connecting to the buyer…'}</p></main>;

  return (
    <main className="page">
      <a href="#/">← Market</a>
      <h1 className="lede small-lede">Your buyer.</h1>
      <p className="mono muted">mandate {status.mandateName} · LLM spend ${status.llmSpendUsd.toFixed(3)}</p>

      <section className={`proof ${status.killed || mandate?.paused ? 'proof--bad' : 'proof--ok'}`}>
        <p className="proof-line">
          {status.killed ? 'Kill switch is ON. Nothing is traded.' : !mandate ? 'Mandate unreadable. The buyer is failing safe (not trading).' : mandate.paused ? 'Paused by the ENS pause flag.' : 'Running within your mandate.'}
        </p>
      </section>

      <div className="controls">
        <button disabled={busy || !mandate} onClick={() => mandate && run(mandate.paused ? 'Resume' : 'Pause', () => savePaused(status.mandateName, !mandate.paused))}>
          {mandate?.paused ? 'Resume (wallet-signed)' : 'Pause (wallet-signed)'}
        </button>
        <label>
          Control token
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" disabled={insecureRemoteKill} />
        </label>
        <button className="danger" disabled={busy || !token || insecureRemoteKill} onClick={() => run(status.killed ? 'Resume buyer' : 'Kill switch', () => setKill(token, !status.killed))}>
          {status.killed ? 'Clear kill switch' : 'Kill switch'}
        </button>
      </div>
      {insecureRemoteKill ? <p className="bad small">Kill switch disabled: VITE_BUYER_URL uses unencrypted HTTP on a remote host ({buyerBase}).</p> : null}

      <details className="panel" open>
        <summary>Mandate limits (ENS records)</summary>
        <p className="muted small">Now: {mandate ? `max ${mandate.maxPerStrategy} HBAR per strategy · max drawdown ${mandate.maxDrawdownPct}%` : 'unreadable'}. Saving sends a wallet-signed ENS transaction on Sepolia.</p>
        <div className="controls">
          <label>Max HBAR per strategy<input inputMode="decimal" value={form.maxPerStrategy} onChange={(e) => setForm({ ...form, maxPerStrategy: e.target.value })} placeholder={String(mandate?.maxPerStrategy ?? '')} /></label>
          <label>Max drawdown %<input inputMode="decimal" value={form.maxDrawdownPct} onChange={(e) => setForm({ ...form, maxDrawdownPct: e.target.value })} placeholder={String(mandate?.maxDrawdownPct ?? '')} /></label>
          <button
            disabled={busy || !mandate}
            onClick={() =>
              mandate &&
              run('Save mandate', async () => {
                const maxPerStrategy = form.maxPerStrategy ? Number(form.maxPerStrategy) : mandate.maxPerStrategy;
                const maxDrawdownPct = form.maxDrawdownPct ? Number(form.maxDrawdownPct) : mandate.maxDrawdownPct;
                if (!Number.isFinite(maxPerStrategy) || maxPerStrategy < 0) throw new Error('Max HBAR per strategy must be >= 0');
                if (!Number.isFinite(maxDrawdownPct) || maxDrawdownPct < 0 || maxDrawdownPct > 100) throw new Error('Max drawdown % must be between 0 and 100');
                return saveMandate(status.mandateName, { paused: mandate.paused, maxPerStrategy, maxDrawdownPct });
              })
            }
          >
            Save to ENS
          </button>
        </div>
      </details>

      {note ? <p role="status" className={note.includes('failed') ? 'bad' : 'ok'}>{note}</p> : null}

      <section className="panel">
        <h2 className="h2">Active strategy holdings</h2>
        {Object.keys(status.holdings).length === 0 ? (
          <p className="muted">No strategy token holdings recorded yet.</p>
        ) : (
          <ul className="replay">
            {Object.entries(status.holdings).map(([n, units]) => (
              <li key={n} className="mono">{n}: {units} base units</li>
            ))}
          </ul>
        )}
      </section>

      {Object.keys(status.dropped).length ? (
        <section className="panel">
          <h2 className="h2">Dropped sellers</h2>
          <ul className="anomalies">{Object.entries(status.dropped).map(([n, r]) => <li key={n}><span className="mono">{n}</span>: {r}</li>)}</ul>
        </section>
      ) : null}

      <section className="panel">
        <h2 className="h2">Decisions and reasons</h2>
        {status.recent.length === 0 ? <p className="muted">No decisions yet.</p> : null}
        <ul className="decisions">
          {status.recent.map((d) => (
            <li key={d.seq}>
              <span className={`act act--${d.action}`}>{d.action}</span>
              <span className="mono small muted">{d.seller}</span>
              <span>{d.reason}</span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
