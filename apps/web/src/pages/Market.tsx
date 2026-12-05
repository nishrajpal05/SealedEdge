import { useEffect, useState } from 'react';
import type { MarketRow } from '@sealededge/core/browser';
import { fetchMarket } from '../api';
import { pct } from '../format';
import { z } from 'zod';
import { SoakPanel } from '../components/SoakPanel';

const DemoIndex = z.object({ sellers: z.array(z.object({ name: z.string(), file: z.string(), exportedAt: z.string() })) });
const MARKET_POLL_MS = 15_000;

export function Market() {
  const [rows, setRows] = useState<MarketRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [demos, setDemos] = useState<z.infer<typeof DemoIndex>['sellers']>([]);
  useEffect(() => {
    let active = true;
    const refresh = () => fetchMarket().then(
      (data) => { if (active) { setRows(data); setError(null); } },
      (e: Error) => { if (active) setError(e.message); },
    );
    void refresh();
    const timer = window.setInterval(() => void refresh(), MARKET_POLL_MS);
    fetch('/demo/index.json').then((r) => r.ok ? r.json() : null).then((v) => {
      if (v && active) setDemos(DemoIndex.parse(v).sellers);
    }).catch(() => undefined);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const hasFallback = Boolean(rows?.some((r) => r.source === 'env-fallback'));
  const badge = error
    ? { cls: 'data-badge bad', text: 'LIVE API UNREACHABLE' }
    : rows === null
      ? { cls: 'data-badge', text: 'CONNECTING TO TESTNET' }
      : hasFallback
        ? { cls: 'data-badge', text: 'ENV-FALLBACK (ENS NOT READ)' }
        : { cls: 'data-badge data-badge--live', text: 'LIVE TESTNET LEDGER' };

  return (
    <main className="page">
      <p className={badge.cls}>{badge.text}</p>
      <h1 className="lede">Decisions, sealed before they happen.</h1>
      <p className="sub">Sellers commit each decision to Hedera Consensus Service first, then trade. Ranked by verified score. Open one to check the proof yourself.</p>
      <SoakPanel />
      {error ? (
        <div className="panel" role="alert">
          <p className="bad">Live testnet API unreachable: {error}</p>
          <p className="muted small">
            Live verification requires the API and Hedera/Sepolia testnets. You can inspect the offline, clearly labelled{' '}
            <a href="#/demo/simulated-momentum">Simulated Demo Mode →</a> without mixing simulated records into live data.
          </p>
        </div>
      ) : null}
      {rows === null && !error ? <p className="muted">Reading the ledger…</p> : null}
      {rows?.length === 0 ? <p className="muted">No sealed sellers found yet.</p> : null}
      <ol className="board">
        {rows?.map((r, i) => (
          <li key={r.name}>
            <a href={`#/s/${r.name}`} className="board-row">
              <span className="rank">{i + 1}</span>
              <span className="board-main">
                <span className="seller-name">{r.name}</span>
                <span className="muted small">
                  {r.decisions} decisions · {r.executed} trades · committed first {pct(r.preCommitRatio)} · matched {pct(r.executionMatchRatio)}
                  {r.sealMismatch ? <span className="bad"> · seal mismatch</span> : null}
                  {r.source === 'env-fallback' ? ' · ENS not read' : ''}
                </span>
              </span>
              <span className="score" title={r.provisional ? 'Provisional: fewer than 10 decisions' : 'Verified score'}>
                {r.score}
                {r.provisional ? <sup>prov.</sup> : null}
              </span>
            </a>
          </li>
        ))}
      </ol>
      <p className="small"><a href="#/console">Owner console →</a></p>
      {demos.length ? (
        <section className="panel">
          <h2 className="h2">Offline &amp; recorded demos</h2>
          {demos.map((d) => (
            <p key={d.name}>
              <a href={`#/demo/${encodeURIComponent(d.name.replace(/[^a-z0-9.-]/gi, '-'))}`}>{d.name}</a>{' '}
              <span className="muted small">· {d.name.startsWith('simulated-') ? 'SIMULATED' : 'recorded data'}</span>
            </p>
          ))}
        </section>
      ) : null}
    </main>
  );
}
