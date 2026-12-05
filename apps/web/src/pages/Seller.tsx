import { useEffect, useRef, useState } from 'react';
import type { SellerReport } from '@sealededge/core/browser';
import { fetchReport } from '../api';
import { CheckRecord } from '../components/CheckRecord';
import { Ledger } from '../components/Ledger';
import { Replay } from '../components/Replay';
import { formatDate, hashscanTopic, pct, shortHash } from '../format';

const POLL_MS = 15_000;

export function Seller({ name }: { name: string }) {
  const [report, setReport] = useState<SellerReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seen = useRef(0);
  const [freshAfter, setFreshAfter] = useState(Number.MAX_SAFE_INTEGER);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetchReport(name).then(
        (r) => {
          if (!alive) return;
          const top = r.cycles[r.cycles.length - 1]?.seq ?? 0;
          // Only animate seals that arrive after the first load.
          setFreshAfter(seen.current === 0 ? Number.MAX_SAFE_INTEGER : seen.current);
          seen.current = top;
          setReport(r);
          setError(null);
        },
        (e: Error) => alive && setError(e.message),
      );
    void load();
    const t = setInterval(load, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [name]);

  if (error && !report) return <main className="page"><a href="#/">← Market</a><p className="bad" role="alert">{error}</p></main>;
  if (!report) return <main className="page"><a href="#/">← Market</a><p className="muted">Reading the ledger…</p></main>;

  const s = report.summary;
  const allGood = s.failed === 0 && s.executed > 0;
  const proven = report.cycles.filter((c) => c.status === 'verified').length;

  return (
    <main className="page">
      <a href="#/">← Market</a>
      <p className="data-badge data-badge--live">LIVE TESTNET VERIFIER</p>
      <header className="seller-head">
        <h1>{report.seller.name}</h1>
        <p className="mono muted">
          topic <a href={hashscanTopic(report.seller.topicId)} target="_blank" rel="noreferrer">{report.seller.topicId}</a>
          {report.seller.sealHash ? <> · seal {shortHash(report.seller.sealHash)}</> : null}
          {report.seller.sealMatchesCommits === false ? <span className="bad"> · seal differs from commits</span> : null}
          {report.seller.source === 'env-fallback' ? <span> · identity not read from ENS</span> : null}
        </p>
      </header>

      <section className={`proof ${s.failed > 0 ? 'proof--bad' : allGood ? 'proof--ok' : ''}`} aria-live="polite">
        {s.executed === 0 ? (
          <p className="proof-line">{s.cycles} decisions sealed. No trades yet.</p>
        ) : (
          <>
            <p className="proof-num">
              {proven}<span className="of"> of {s.executed}</span>
            </p>
            <p className="proof-line">
              {s.failed > 0 ? `trades failed verification (${s.failed}).` : 'trades were committed before they were executed.'}
            </p>
          </>
        )}
      </section>

      <dl className="stats">
        <div><dt>Decisions sealed</dt><dd>{s.cycles}</dd></div>
        <div><dt>Held</dt><dd>{s.held}</dd></div>
        <div><dt>Committed first</dt><dd>{pct(s.preCommitRatio)}</dd></div>
        <div><dt>Execution match</dt><dd>{pct(s.executionMatchRatio)}</dd></div>
        <div><dt>Since</dt><dd>{s.firstCommitTs ? formatDate(s.firstCommitTs) : '—'}</dd></div>
      </dl>

      {report.anomalies.length ? (
        <ul className="anomalies" role="alert">{report.anomalies.map((a) => <li key={a}>{a}</li>)}</ul>
      ) : null}
      {error ? <p className="bad" role="status">Showing last good data. Refresh failed: {error}</p> : null}

      <Ledger report={report} freshAfter={freshAfter} />
      <Replay name={name} />
      <CheckRecord report={report} />
    </main>
  );
}
