import { canonicalize, hashOf, type CommitMessage, type Decision, type Snapshot, type StrategySpec } from '@sealededge/core';
import { getStrategy } from './index';
import { parseSpec, specHash } from './spec';

export interface RevealedRecord {
  seq: number;
  snapshot: Snapshot;
  decision: Decision;
}

export interface ReplayRow {
  seq: number;
  committed: boolean;
  snapshotHashOk: boolean;
  decisionHashOk: boolean;
  specHashOk: boolean;
  /** Re-running the spec on the snapshot yields exactly the revealed decision. */
  reproduced: boolean;
  match: boolean;
}

export interface ReplayResult {
  specHash: string;
  rows: ReplayRow[];
  matched: number;
  mismatched: number;
}

/**
 * Re-runs the revealed spec on every revealed snapshot and compares with the revealed decision and with
 * the hashes committed on HCS. "match" = pre-registered AND provably what the spec produced.
 */
export function replay(rawSpec: unknown, records: RevealedRecord[], commits: Map<number, CommitMessage>): ReplayResult {
  const spec: StrategySpec = parseSpec(rawSpec);
  const hash = specHash(spec);
  const strategy = getStrategy(spec.type);
  const rows = records
    .slice()
    .sort((a, b) => a.seq - b.seq)
    .map((r): ReplayRow => {
      const c = commits.get(r.seq);
      let reproduced = false;
      try {
        reproduced = canonicalize(strategy.decide(r.snapshot, spec)) === canonicalize(r.decision);
      } catch {
        reproduced = false;
      }
      const snapshotHashOk = !!c && hashOf(r.snapshot) === c.snapshotHash;
      const decisionHashOk = !!c && hashOf(r.decision) === c.decisionHash;
      const specHashOk = !!c && c.specHash === hash;
      return { seq: r.seq, committed: !!c, snapshotHashOk, decisionHashOk, specHashOk, reproduced, match: !!c && snapshotHashOk && decisionHashOk && specHashOk && reproduced };
    });
  const matched = rows.filter((x) => x.match).length;
  return { specHash: hash, rows, matched, mismatched: rows.length - matched };
}
