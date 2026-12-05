import { useEffect, useState } from 'react';
import type { ReplayResponse } from '@sealededge/core/browser';
import { fetchReplay } from '../api';
import { Seal } from './Seal';

/** Reveal & replay: the seller's full spec is re-run on every revealed snapshot and compared with HCS. */
export function Replay({ name }: { name: string }) {
  const [res, setRes] = useState<ReplayResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchReplay(name).then(setRes, (e: Error) => setError(e.message));
  }, [name]);

  return (
    <details className="panel" open={res?.revealed === true}>
      <summary>Reveal and replay</summary>
      {error ? <p className="bad">{error}</p> : null}
      {!res && !error ? <p className="muted">Checking…</p> : null}
      {res && !res.revealed ? <p className="muted">Not revealed: {res.reason}. Until it reveals, the seal proves order and integrity, not that decisions came from a particular spec.</p> : null}
      {res?.revealed ? (
        <>
          <p className={res.result.mismatched === 0 ? 'ok' : 'bad'} role="status">
            {res.result.matched} of {res.result.rows.length} decisions are provably what the spec produced.
            {res.result.mismatched ? ` ${res.result.mismatched} do not match.` : ''}
          </p>
          <ul className="replay">
            {res.result.rows.map((r) => (
              <li key={r.seq}>
                <Seal state={r.match ? 'sealed' : 'failed'} size={16} />
                <span className="mono">#{r.seq}</span>
                <span className="muted small">
                  {r.match ? 'spec reproduces decision, hashes match' : [!r.committed && 'not committed', !r.snapshotHashOk && 'snapshot hash differs', !r.decisionHashOk && 'decision hash differs', !r.specHashOk && 'spec hash differs', !r.reproduced && 'spec would not produce this decision'].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </details>
  );
}
