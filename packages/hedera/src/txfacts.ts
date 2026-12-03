import type { TxFacts } from '@sealededge/core';
import { toMirrorTxId, type MirrorTx } from './mirror';

export function buildTxFacts(txId: string, records: MirrorTx[], account: string): TxFacts {
  const parent = records.find((r) => (r.nonce ?? 0) === 0) ?? records[0];
  if (!parent) throw new Error(`no mirror records for ${txId}`);
  let hbar = 0n;
  const tokens: Record<string, bigint> = {};
  for (const r of records) {
    for (const t of r.transfers) if (t.account === account) hbar += BigInt(t.amount);
    for (const t of r.token_transfers) if (t.account === account) tokens[t.token_id] = (tokens[t.token_id] ?? 0n) + BigInt(t.amount);
  }
  return {
    txId,
    consensusTimestamp: parent.consensus_timestamp,
    result: parent.result,
    payer: toMirrorTxId(parent.transaction_id).split('-')[0] ?? '',
    hbarDelta: hbar.toString(),
    tokenDeltas: Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, v.toString()])),
    chargedFee: String(parent.charged_tx_fee ?? 0),
  };
}
