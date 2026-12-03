import type { TxFacts, VerifyInput } from '@sealededge/core';
import { decodeMessages } from './ledger';
import type { MirrorClient } from './mirror';
import { buildTxFacts } from './txfacts';


const txCache = new Map<string, TxFacts>();

export interface TopicTarget {
  topicId: string;
  accountId: string | null;
  assetTokenId: string;
}


export async function collectVerifyInput(mirror: MirrorClient, t: TopicTarget): Promise<VerifyInput> {
  const { messages } = decodeMessages(await mirror.topicMessages(t.topicId));
  const commits = messages.flatMap((m) => (m.msg.t === 'commit' ? [{ ...m, msg: m.msg }] : []));
  const postTrades = messages.flatMap((m) => (m.msg.t === 'posttrade' ? [{ ...m, msg: m.msg }] : []));

  const txs: Record<string, TxFacts> = {};
  const wanted = [...new Set(postTrades.filter((p) => p.msg.status === 'executed' && p.msg.txId).map((p) => p.msg.txId!))];
  await Promise.all(
    wanted.map(async (txId) => {
      const cached = txCache.get(txId);
      if (cached) return void (txs[txId] = cached);
      const records = await mirror.transaction(txId);
      if (!records || !t.accountId) return;
      const facts = buildTxFacts(txId, records, t.accountId);
      txCache.set(txId, facts);
      txs[txId] = facts;
    }),
  );
  return { commits, postTrades, txs, sellerAccountId: t.accountId, assetTokenId: t.assetTokenId };
}
