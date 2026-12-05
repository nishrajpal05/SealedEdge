import { describe, expect, it } from 'vitest';
import { MirrorClient, type MirrorTx } from '@sealededge/hedera';
import { verifyTransferPayment } from './seller';

const req = { rail: 'transfer' as const, payTo: '0.0.100', amountTinybar: '5000000', memo: 'sealededge:s:7' };
const tx = (over: Partial<MirrorTx>): MirrorTx => ({
  consensus_timestamp: '1.1', result: 'SUCCESS', transaction_id: '0.0.200-1-1', nonce: 0,
  memo_base64: Buffer.from(req.memo).toString('base64'),
  transfers: [{ account: '0.0.200', amount: -5_000_000 }, { account: '0.0.100', amount: 5_000_000 }], token_transfers: [], ...over,
});
const mirrorWith = (t: MirrorTx | null) =>
  Object.assign(new MirrorClient('http://x'), { awaitTransaction: async () => { if (!t) throw new Error('nope'); return [t]; } });

describe('verifyTransferPayment', () => {
  it('accepts a matching payment', async () => {
    expect((await verifyTransferPayment(mirrorWith(tx({})), '0.0.200@1.1', req)).ok).toBe(true);
  });
  it('rejects wrong memo, underpayment, failed tx, invalid tx id and unknown tx', async () => {
    expect((await verifyTransferPayment(mirrorWith(tx({ memo_base64: Buffer.from('x').toString('base64') })), '0.0.200@1.1', req)).ok).toBe(false);
    expect((await verifyTransferPayment(mirrorWith(tx({ transfers: [{ account: '0.0.100', amount: 1 }] })), '0.0.200@1.1', req)).ok).toBe(false);
    expect((await verifyTransferPayment(mirrorWith(tx({ result: 'INSUFFICIENT_PAYER_BALANCE' })), '0.0.200@1.1', req)).ok).toBe(false);
    expect((await verifyTransferPayment(mirrorWith(null), '0.0.200@1.1', req)).ok).toBe(false);
    const bad = await verifyTransferPayment(mirrorWith(tx({})), '../../accounts/0.0.1', req);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toMatch(/invalid/);
  });
});
