import { useEffect, useState } from 'react';
import { z } from 'zod';
import { CommitMessage, Decision, SellerReport, Snapshot, checkRevealedRecord, hashOf } from '@sealededge/core/browser';
import { CheckRecord } from '../components/CheckRecord';
import { Ledger } from '../components/Ledger';
import { formatDate, pct } from '../format';

const DemoData = z.object({
  kind: z.enum(['recorded-public-data', 'simulated-demo']),
  exportedAt: z.string(),
  report: SellerReport,
  proof: z.object({
    commit: CommitMessage,
    record: z.object({ seq: z.number().int(), snapshot: Snapshot, decision: Decision }),
    tamperedDecision: Decision,
  }),
});
type DemoData = z.infer<typeof DemoData>;

export function Demo({ slug }: { slug: string }) {
  const [data, setData] = useState<DemoData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setData(null);
    setError(null);
    fetch(`/demo/${encodeURIComponent(slug)}.json`)
      .then(async (r) => {
        if (!r.ok) throw new Error(`demo dataset not found (${r.status})`);
        return DemoData.parse(await r.json());
      })
      .then((v) => { if (active) setData(v); }, (e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [slug]);

  if (error) return <main className="page"><p className="bad" role="alert">{error}</p><p><a href="#/">← Market</a></p></main>;
  if (!data) return <main className="page"><p className="muted">Loading demo dataset…</p></main>;

  const { report, proof } = data;
  const isSimulated = data.kind === 'simulated-demo';
  const liveProof = checkRevealedRecord(proof.commit, { snapshotHash: hashOf(proof.record.snapshot), decisionHash: hashOf(proof.record.decision) });
  const tamperProof = checkRevealedRecord(proof.commit, { snapshotHash: hashOf(proof.record.snapshot), decisionHash: hashOf(proof.tamperedDecision) });
  const s = report.summary;

  return (
    <main className="page">
      <a href="#/">← Market</a>
      <p className="recorded-banner" role="status">
        {isSimulated
          ? 'SIMULATED DEMO DATA · NOT LIVE ON-CHAIN VERIFICATION'
          : `RECORDED PUBLIC DATA · exported ${new Date(data.exportedAt).toLocaleString()}`}
      </p>
      <h1 className="lede small-lede">{report.seller.name}</h1>
      <p className="sub">
        {isSimulated
          ? 'This seeded, read-only dataset lets you explore SealedEdge verification, timeline checks, and tamper detection when testnets are unavailable. Every record here is SIMULATED.'
          : 'This page shows a saved public report and reveal from a real testnet run. It is not a live ledger view.'}
      </p>

      <dl className="stats">
        <div><dt>Mode</dt><dd>{isSimulated ? 'SIMULATED' : 'Recorded'}</dd></div>
        <div><dt>Decisions sealed</dt><dd>{s.cycles}</dd></div>
        <div><dt>Verified</dt><dd>{s.verified}</dd></div>
        <div><dt>Committed first</dt><dd>{pct(s.preCommitRatio)}</dd></div>
        <div><dt>Since</dt><dd>{s.firstCommitTs ? formatDate(s.firstCommitTs) : '—'}</dd></div>
      </dl>

      <section className="panel">
        <h2 className="h2">Cryptographic commitment &amp; tamper check</h2>
        <p className={liveProof.snapshotOk && liveProof.decisionOk ? 'ok' : 'bad'}>
          Original seq #{proof.record.seq}: snapshot hash {liveProof.snapshotOk ? 'matches' : 'does not match'}; decision hash {liveProof.decisionOk ? 'matches' : 'does not match'}.
        </p>
        <p className={!tamperProof.decisionOk ? 'ok' : 'bad'}>
          Tamper check: altered decision {tamperProof.decisionOk ? 'incorrectly matched' : 'was rejected because its SHA-256 canonical hash differs from the committed decisionHash'}.
        </p>
      </section>

      <Ledger report={report} freshAfter={Number.MAX_SAFE_INTEGER} simulated={isSimulated} />
      <CheckRecord report={report} />

      <details className="panel">
        <summary>Sample revealed record (copy to test above)</summary>
        <pre className="demo-json">{JSON.stringify({ snapshot: proof.record.snapshot, decision: proof.record.decision }, null, 2)}</pre>
      </details>
      <p><a href="#/">← Back to live market</a></p>
    </main>
  );
}
