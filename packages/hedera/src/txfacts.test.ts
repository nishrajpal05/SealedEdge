import { describe, expect, it } from 'vitest';
import { buildTxFacts } from './txfacts';
import { toMirrorTxId, type MirrorTx } from './mirror';
import { decodeMessages } from './ledger';

const rec = (over: Partial<MirrorTx>): MirrorTx => ({
  consensus_timestamp: '1700000010.000000001', result: 'SUCCESS', transaction_id: '0.0.100-1700000000-123456789',
  nonce: 0, charged_tx_fee: 50_000, transfers: [], token_transfers: [], ...over,
});

describe('buildTxFacts', () => {
  it('aggregates parent and child records for the seller account only', () => {
    const records = [
      rec({ transfers: [{ account: '0.0.100', amount: -1_000_050_000 }, { account: '0.0.3', amount: 20_000 }] }),
      rec({ nonce: 1, token_transfers: [{ token_id: '0.0.555', account: '0.0.100', amount: 500 }, { token_id: '0.0.555', account: '0.0.9', amount: -500 }] }),
    ];
    const f = buildTxFacts('0.0.100@1700000000.123456789', records, '0.0.100');
    expect(f).toMatchObject({ hbarDelta: '-1000050000', tokenDeltas: { '0.0.555': '500' }, chargedFee: '50000', payer: '0.0.100', result: 'SUCCESS' });
  });
});

describe('toMirrorTxId', () => {
  it('converts SDK ids and leaves mirror ids alone', () => {
    expect(toMirrorTxId('0.0.100@1700000000.123456789')).toBe('0.0.100-1700000000-123456789');
    expect(toMirrorTxId('0.0.100-1700000000-123456789')).toBe('0.0.100-1700000000-123456789');
  });
});

describe('decodeMessages', () => {
  it('skips undecodable and schema-invalid messages and counts them', () => {
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    const good = JSON.stringify({ v: 1, t: 'commit', sellerId: 's', seq: 1, snapshotHash: 'a'.repeat(64), decisionHash: 'b'.repeat(64), specHash: 'c'.repeat(64), ts: 1 });
    const raw = [
      { consensus_timestamp: '1.1', message: b64(good), sequence_number: 1, topic_id: '0.0.1' },
      { consensus_timestamp: '2.1', message: b64('not json'), sequence_number: 2, topic_id: '0.0.1' },
      { consensus_timestamp: '3.1', message: b64('{"v":1,"t":"commit"}'), sequence_number: 3, topic_id: '0.0.1' },
    ];
    const out = decodeMessages(raw);
    expect(out.messages).toHaveLength(1);
    expect(out.rejected).toBe(2);
  });
});
