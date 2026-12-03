import { verifySeller, type SellerReport } from '@sealededge/core';
import { collectVerifyInput, type MirrorClient } from '@sealededge/hedera';
import type { ResolvedSeller } from './sellers';

export async function buildReport(seller: ResolvedSeller, mirror: MirrorClient): Promise<SellerReport> {
  const input = await collectVerifyInput(mirror, { topicId: seller.topicId, accountId: seller.accountId, assetTokenId: seller.assetTokenId ?? '' });
  const out = verifySeller(input);
  const specHashes = out.summary.specHashes;
  return {
    seller: {
      name: seller.name,
      topicId: seller.topicId,
      accountId: seller.accountId,
      source: seller.source,
      sealHash: seller.sealHash,
      sealMatchesCommits: seller.sealHash ? specHashes.length > 0 && specHashes.every((h) => h === seller.sealHash) : null,
      records: seller.records,
    },
    summary: out.summary,
    cycles: out.cycles,
    anomalies: out.anomalies,
    generatedAt: Date.now(),
  };
}
