import { z } from 'zod';
import type { CommitMessage} from '@sealededge/core';
import { analyzeSeller, assertSafeEndpoint, Decision, Snapshot, fetchJson, type MarketRow, type ReplayResponse, type SellerListItem } from '@sealededge/core';
import { collectVerifyInput, type MirrorClient } from '@sealededge/hedera';
import { replay } from '@sealededge/strategies';
import type { ResolvedSeller } from './sellers';

export async function marketRow(seller: ResolvedSeller, mirror: MirrorClient): Promise<MarketRow> {
  const input = await collectVerifyInput(mirror, { topicId: seller.topicId, accountId: seller.accountId, assetTokenId: seller.assetTokenId ?? '' });
  const a = analyzeSeller(input, { capitalHbar: seller.capitalHbar, band: seller.band, sealHash: seller.sealHash });
  return {
    name: seller.name,
    source: seller.source,
    score: a.score.total,
    provisional: a.score.provisional,
    returnPct: a.returnPct,
    maxDrawdownPct: a.maxDrawdownPct,
    band: seller.band,
    decisions: a.verify.summary.cycles,
    executed: a.verify.summary.executed,
    preCommitRatio: a.verify.summary.preCommitRatio,
    executionMatchRatio: a.verify.summary.executionMatchRatio,
    sealMismatch: a.sealMismatch,
  };
}

export async function buildMarket(list: SellerListItem[], resolve: (n: string) => Promise<ResolvedSeller | null>, mirror: MirrorClient): Promise<MarketRow[]> {
  const rows = await Promise.all(
    list.map(async (item) => {
      const s = await resolve(item.name);
      return s ? marketRow(s, mirror).catch(() => null) : null;
    }),
  );
  return rows.filter((r): r is MarketRow => r !== null).sort((a, b) => b.score - a.score);
}

const Reveal = z.object({
  spec: z.unknown(),
  records: z.array(z.object({ seq: z.number().int(), snapshot: Snapshot, decision: Decision })),
});

/** Pulls the seller's revealed spec + snapshots and re-runs the strategy against what HCS committed. */
export async function buildReplay(seller: ResolvedSeller, mirror: MirrorClient, allowLocal: boolean): Promise<ReplayResponse> {
  if (!seller.endpoint) return { revealed: false, reason: 'seller has no endpoint record' };
  try {
    await assertSafeEndpoint(seller.endpoint, allowLocal);
  } catch (err) {
    return { revealed: false, reason: (err as Error).message };
  }
  let reveal;
  try {
    reveal = await fetchJson(`${seller.endpoint.replace(/\/$/, '')}/reveal`, Reveal, { call: 'seller.reveal', nullOn: [403, 404], timeoutMs: 15_000, retries: 1 });
  } catch (err) {
    return { revealed: false, reason: `seller endpoint unreachable: ${String((err as Error).message).slice(0, 120)}` };
  }
  if (!reveal) return { revealed: false, reason: 'seller has not revealed yet' };
  const input = await collectVerifyInput(mirror, { topicId: seller.topicId, accountId: seller.accountId, assetTokenId: seller.assetTokenId ?? '' });
  const commits = new Map<number, CommitMessage>(input.commits.map((c) => [c.msg.seq, c.msg]));
  return { revealed: true, result: replay(reveal.spec, reveal.records, commits) };
}
