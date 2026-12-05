import { useState } from 'react';
import type { CycleVerdict, SellerReport } from '@sealededge/core/browser';
import { formatLead, formatTs, hashscanTx, mirrorMessageUrl, shortHash } from '../format';
import { Seal, type SealState } from './Seal';

function sealState(c: CycleVerdict, fresh: boolean): SealState {
  if (c.status === 'failed') return 'failed';
  if (c.status === 'pending') return 'pending';
  if (c.status === 'hold') return 'hold';
  return fresh ? 'landing' : 'sealed';
}

function Row({ c, topicId, fresh, simulated }: { c: CycleVerdict; topicId: string; fresh: boolean; simulated?: boolean }) {
  const [open, setOpen] = useState(false);
  const checks = c.checks;
  return (
    <li className={`row row--${c.status}`}>
      <button className="row-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Seal state={sealState(c, fresh)} />
        <span className="seq">#{c.seq}</span>
        <span className={`act act--${c.action ?? 'none'}`}>{c.action ?? '…'}</span>
        <span className="timeline" aria-label="committed before executed">
          <span className="t">{c.commitTs ? formatTs(c.commitTs) : '—'}</span>
          {c.execTs && c.leadNanos ? (
            <>
              <span className="lead">{formatLead(c.leadNanos)}</span>
              <span className="t">{formatTs(c.execTs)}</span>
            </>
          ) : (
            <span className="lead muted">{c.status === 'hold' ? 'no trade' : 'awaiting'}</span>
          )}
        </span>
      </button>
      {open ? (
        <dl className="detail">
          <dt>Committed before executed</dt>
          <dd>{flag(checks.committedBeforeExecuted)}</dd>
          <dt>Execution matches chain</dt>
          <dd>{flag(checks.executionMatch)}</dd>
          <dt>Post-trade bound to commit</dt>
          <dd>{flag(checks.bindingOk)}</dd>
          {c.commitHashes ? (
            <>
              <dt>snapshotHash</dt>
              <dd className="mono">{c.commitHashes.snapshotHash}</dd>
              <dt>decisionHash</dt>
              <dd className="mono">{c.commitHashes.decisionHash}</dd>
              <dt>specHash</dt>
              <dd className="mono" title={c.commitHashes.specHash}>{shortHash(c.commitHashes.specHash)}</dd>
            </>
          ) : null}
          <dt>Proof</dt>
          <dd className="links">
            {simulated ? (
              <span className="muted">SIMULATED — no live HashScan transaction</span>
            ) : (
              <>
                {c.commitTs ? (
                  <>
                    <a href={hashscanTx(c.commitTs)} target="_blank" rel="noreferrer">commit on HashScan</a>
                    <a href={mirrorMessageUrl(topicId, c.commitTs)} target="_blank" rel="noreferrer">raw mirror message</a>
                  </>
                ) : null}
                {c.txId ? <a href={hashscanTx(c.txId)} target="_blank" rel="noreferrer">swap on HashScan</a> : null}
              </>
            )}
          </dd>
          {c.notes.length ? (
            <>
              <dt>Notes</dt>
              <dd className="bad">{c.notes.join(' · ')}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
    </li>
  );
}

const flag = (v: boolean | null) => (v === null ? <span className="muted">n/a</span> : v ? <span className="ok">pass</span> : <span className="bad">fail</span>);

export function Ledger({ report, freshAfter, simulated }: { report: SellerReport; freshAfter: number; simulated?: boolean }) {
  const rows = [...report.cycles].reverse();
  return (
    <ol className="ledger" aria-label="Sealed decisions, newest first">
      {rows.map((c) => (
        <Row key={c.seq} c={c} topicId={report.seller.topicId} fresh={c.seq > freshAfter} simulated={simulated} />
      ))}
    </ol>
  );
}
