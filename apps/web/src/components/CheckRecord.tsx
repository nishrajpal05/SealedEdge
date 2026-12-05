import { useMemo, useState } from 'react';
import { checkRevealedRecord, hashOf, type SellerReport } from '@sealededge/core/browser';

/** Hashes a pasted {snapshot, decision} in the browser and compares it with what was committed on HCS. */
export function CheckRecord({ report }: { report: SellerReport }) {
  const committed = report.cycles.filter((c) => c.commitHashes);
  const [seq, setSeq] = useState<number | ''>(committed[committed.length - 1]?.seq ?? '');
  const [text, setText] = useState('');

  const result = useMemo(() => {
    const cycle = committed.find((c) => c.seq === seq);
    if (!cycle?.commitHashes || !text.trim()) return null;
    try {
      const parsed = JSON.parse(text) as { snapshot?: unknown; decision?: unknown };
      if (parsed.snapshot === undefined || parsed.decision === undefined) return { error: 'JSON needs both "snapshot" and "decision".' };
      return checkRevealedRecord(cycle.commitHashes, { snapshotHash: hashOf(parsed.snapshot), decisionHash: hashOf(parsed.decision) });
    } catch (e) {
      return { error: `Could not hash that: ${(e as Error).message}` };
    }
  }, [committed, seq, text]);

  return (
    <details className="panel">
      <summary>Check a record against its commitment</summary>
      <p className="muted">
        Paste a revealed <code>{'{ "snapshot": …, "decision": … }'}</code>. It is hashed here in your browser and compared with the hashes on HCS. Any changed character fails.
      </p>
      <label>
        Decision #
        <select value={seq} onChange={(e) => setSeq(Number(e.target.value))}>
          {committed.map((c) => (
            <option key={c.seq} value={c.seq}>{c.seq}</option>
          ))}
        </select>
      </label>
      <textarea rows={7} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} aria-label="Revealed record JSON" />
      {result && 'error' in result ? <p className="bad" role="status">{result.error}</p> : null}
      {result && 'snapshotOk' in result ? (
        <p role="status" className={result.snapshotOk && result.decisionOk ? 'ok' : 'bad'}>
          snapshot {result.snapshotOk ? 'matches' : 'DOES NOT match'} · decision {result.decisionOk ? 'matches' : 'DOES NOT match'}
        </p>
      ) : null}
    </details>
  );
}
