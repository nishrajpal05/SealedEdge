import type { CommitMessage, PostTradeMessage, Stamped } from './schemas';
import type { CycleVerdict, ReportSummary } from './report';
import { compareTs, tsToNanos } from './timestamps';


export interface TxFacts {
  txId: string;
  consensusTimestamp: string;
  result: string;
  payer: string;
  
  hbarDelta: string;
  
  tokenDeltas: Record<string, string>;
  chargedFee: string;
}

export interface VerifyInput {
  commits: Stamped<CommitMessage>[];
  postTrades: Stamped<PostTradeMessage>[];
  
  txs: Record<string, TxFacts>;
  sellerAccountId: string | null;
  assetTokenId: string;
}

export interface VerifyOutput {
  cycles: CycleVerdict[];
  summary: ReportSummary;
  anomalies: string[];
}

const FILL_TOLERANCE_BPS = 100n; // 1%
const FILL_TOLERANCE_ABS = 100n; // tinybar


export function fillMatches(post: PostTradeMessage, facts: TxFacts, assetTokenId: string): boolean {
  if (post.amountIn === undefined || post.amountOut === undefined) return false;
  const amountIn = BigInt(post.amountIn);
  const amountOut = BigInt(post.amountOut);
  const hbar = BigInt(facts.hbarDelta);
  const fee = BigInt(facts.chargedFee);
  const token = BigInt(facts.tokenDeltas[assetTokenId] ?? '0');
  const within = (a: bigint, b: bigint) => {
    const diff = a > b ? a - b : b - a;
    return diff <= (b * FILL_TOLERANCE_BPS) / 10_000n + FILL_TOLERANCE_ABS;
  };
  if (post.action === 'BUY') return token === amountOut && within(-hbar - fee, amountIn);
  if (post.action === 'SELL') return token === -amountIn && within(hbar + fee, amountOut);
  return false;
}

function firstBySeq<T extends { seq: number }>(items: Stamped<T>[], dupes: string[], label: string): Map<number, Stamped<T>> {
  const out = new Map<number, Stamped<T>>();
  const sorted = [...items].sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  for (const it of sorted) {
    if (out.has(it.msg.seq)) dupes.push(`duplicate ${label} for seq ${it.msg.seq} ignored (first consensus wins)`);
    else out.set(it.msg.seq, it);
  }
  return out;
}

export function verifySeller(input: VerifyInput): VerifyOutput {
  const anomalies: string[] = [];
  const commits = firstBySeq(input.commits, anomalies, 'commit');
  const posts = firstBySeq(input.postTrades, anomalies, 'post-trade');
  const specHashes = [...new Set(input.commits.map((c) => c.msg.specHash))];
  const seqs = [...new Set([...commits.keys(), ...posts.keys()])].sort((a, b) => a - b);

  seqs.forEach((seq, i) => {
    if (i > 0 && seq !== seqs[i - 1]! + 1) anomalies.push(`gap in seq between ${seqs[i - 1]} and ${seq}`);
  });
  if (specHashes.length > 1) anomalies.push(`specHash changed ${specHashes.length - 1} time(s) within the topic`);

  const cycles: CycleVerdict[] = seqs.map((seq) => {
    const commit = commits.get(seq);
    const post = posts.get(seq);
    const notes: string[] = [];
    const base: CycleVerdict = {
      seq,
      action: post?.msg.action ?? null,
      status: 'pending',
      commitTs: commit?.consensusTimestamp ?? null,
      commitHashes: commit
        ? { snapshotHash: commit.msg.snapshotHash, decisionHash: commit.msg.decisionHash, specHash: commit.msg.specHash }
        : null,
      postTradeTs: post?.consensusTimestamp ?? null,
      txId: post?.msg.txId ?? null,
      execTs: null,
      leadNanos: null,
      checks: { committedBeforeExecuted: null, bindingOk: null, executionMatch: null, specConsistent: specHashes.length <= 1 },
      notes,
    };
    if (!commit) {
      notes.push('post-trade record has no commit');
      return { ...base, status: 'failed' };
    }
    if (!post) return base;

    base.checks.bindingOk = post.msg.decisionHash === commit.msg.decisionHash && post.msg.sellerId === commit.msg.sellerId;
    if (!base.checks.bindingOk) notes.push('post-trade does not reference the committed decision');
    if (compareTs(post.consensusTimestamp, commit.consensusTimestamp) <= 0) {
      base.checks.bindingOk = false;
      notes.push('post-trade consensus is not after commit consensus');
    }

    if (post.msg.action === 'HOLD' || post.msg.status === 'none') {
      return { ...base, status: base.checks.bindingOk ? 'hold' : 'failed' };
    }
    if (post.msg.status !== 'executed') {
      notes.push(`trade ${post.msg.status}${post.msg.note ? `: ${post.msg.note}` : ''}`);
      return { ...base, status: base.checks.bindingOk ? 'hold' : 'failed' };
    }

    const facts = post.msg.txId ? input.txs[post.msg.txId] : undefined;
    if (!facts) {
      notes.push('transaction not found on the mirror node');
      return { ...base, status: 'pending' };
    }
    base.execTs = facts.consensusTimestamp;
    const lead = tsToNanos(facts.consensusTimestamp) - tsToNanos(commit.consensusTimestamp);
    base.leadNanos = lead.toString();
    base.checks.committedBeforeExecuted = lead > 0n;
    if (!base.checks.committedBeforeExecuted) notes.push('execution consensus is not after commit consensus');
    const payerOk = input.sellerAccountId === null || facts.payer === input.sellerAccountId;
    if (!payerOk) notes.push(`transaction payer ${facts.payer} is not the seller account`);
    base.checks.executionMatch = facts.result === 'SUCCESS' && payerOk && fillMatches(post.msg, facts, input.assetTokenId);
    if (!base.checks.executionMatch) notes.push(`execution does not match claim (result=${facts.result})`);

    const ok = base.checks.bindingOk && base.checks.committedBeforeExecuted && base.checks.executionMatch && base.checks.specConsistent;
    return { ...base, status: ok ? 'verified' : 'failed' };
  });

  const executed = cycles.filter((c) => c.checks.committedBeforeExecuted !== null);
  const matched = cycles.filter((c) => c.checks.executionMatch !== null);
  const commitTs = cycles.map((c) => c.commitTs).filter((t): t is string => t !== null);
  const summary: ReportSummary = {
    cycles: cycles.length,
    executed: executed.length,
    held: cycles.filter((c) => c.status === 'hold').length,
    verified: cycles.filter((c) => c.status === 'verified').length,
    failed: cycles.filter((c) => c.status === 'failed').length,
    pending: cycles.filter((c) => c.status === 'pending').length,
    preCommitRatio: executed.length ? executed.filter((c) => c.checks.committedBeforeExecuted).length / executed.length : null,
    executionMatchRatio: matched.length ? matched.filter((c) => c.checks.executionMatch).length / matched.length : null,
    specConsistent: specHashes.length <= 1,
    specHashes,
    firstCommitTs: commitTs[0] ?? null,
    lastCommitTs: commitTs[commitTs.length - 1] ?? null,
  };
  return { cycles, summary, anomalies };
}


export function checkRevealedRecord(
  commit: Pick<CommitMessage, 'snapshotHash' | 'decisionHash'>,
  hashes: { snapshotHash: string; decisionHash: string },
): { snapshotOk: boolean; decisionOk: boolean } {
  return {
    snapshotOk: commit.snapshotHash === hashes.snapshotHash,
    decisionOk: commit.decisionHash === hashes.decisionHash,
  };
}
