import { describe, expect, it } from 'vitest';
import type { CommitMessage, PostTradeMessage, Stamped } from './schemas';
import { verifySeller, type TxFacts } from './verify';
import { compareTs } from './timestamps';

const H = (c: string) => c.repeat(64);
const SELLER = '0.0.100';
const ASSET = '0.0.555';

const commit = (seq: number, ts: string, over: Partial<CommitMessage> = {}): Stamped<CommitMessage> => ({
  msg: { v: 1, t: 'commit', sellerId: 'momentum.x.eth', seq, snapshotHash: H('a'), decisionHash: H('b'), specHash: H('c'), ts: 0, ...over },
  consensusTimestamp: ts,
  sequenceNumber: seq * 2 - 1,
});
const post = (seq: number, ts: string, over: Partial<PostTradeMessage> = {}): Stamped<PostTradeMessage> => ({
  msg: {
    v: 1, t: 'posttrade', sellerId: 'momentum.x.eth', seq, decisionHash: H('b'), action: 'BUY', status: 'executed',
    txId: '0.0.100@1.1', amountIn: '1000000000', amountOut: '500', ts: 0, ...over,
  },
  consensusTimestamp: ts,
  sequenceNumber: seq * 2,
});
const facts = (over: Partial<TxFacts> = {}): TxFacts => ({
  txId: '0.0.100@1.1', consensusTimestamp: '1700000010.000000000', result: 'SUCCESS', payer: SELLER,
  hbarDelta: '-1000050000', tokenDeltas: { [ASSET]: '500' }, chargedFee: '50000', ...over,
});
const run = (c: Stamped<CommitMessage>[], p: Stamped<PostTradeMessage>[], txs: Record<string, TxFacts>) =>
  verifySeller({ commits: c, postTrades: p, txs, sellerAccountId: SELLER, assetTokenId: ASSET });

describe('verifySeller', () => {
  it('verifies a commit-before-execution BUY whose fill matches', () => {
    const out = run([commit(1, '1700000000.000000000')], [post(1, '1700000012.000000000')], { '0.0.100@1.1': facts() });
    expect(out.cycles[0]!.status).toBe('verified');
    expect(out.cycles[0]!.leadNanos).toBe('10000000000');
    expect(out.summary.preCommitRatio).toBe(1);
  });
  it('fails when execution consensus precedes the commit (backdating)', () => {
    const out = run([commit(1, '1700000020.000000000')], [post(1, '1700000030.000000000')], { '0.0.100@1.1': facts() });
    expect(out.cycles[0]!.checks.committedBeforeExecuted).toBe(false);
    expect(out.cycles[0]!.status).toBe('failed');
    expect(out.summary.preCommitRatio).toBe(0);
  });
  it('detects a post-trade that claims different amounts than the chain', () => {
    const out = run([commit(1, '1700000000.000000000')], [post(1, '1700000012.000000000', { amountOut: '999' })], { '0.0.100@1.1': facts() });
    expect(out.cycles[0]!.checks.executionMatch).toBe(false);
    expect(out.cycles[0]!.status).toBe('failed');
  });
  it('detects a post-trade bound to a different decision', () => {
    const out = run([commit(1, '1700000000.000000000')], [post(1, '1700000012.000000000', { decisionHash: H('d') })], { '0.0.100@1.1': facts() });
    expect(out.cycles[0]!.checks.bindingOk).toBe(false);
    expect(out.cycles[0]!.status).toBe('failed');
  });
  it('detects a transaction paid by someone else', () => {
    const out = run([commit(1, '1700000000.000000000')], [post(1, '1700000012.000000000')], { '0.0.100@1.1': facts({ payer: '0.0.999' }) });
    expect(out.cycles[0]!.checks.executionMatch).toBe(false);
  });
  it('matches a SELL fill', () => {
    const p = post(1, '1700000012.000000000', { action: 'SELL', amountIn: '500', amountOut: '990000000' });
    const f = facts({ hbarDelta: '989950000', tokenDeltas: { [ASSET]: '-500' } });
    expect(run([commit(1, '1700000000.000000000')], [p], { '0.0.100@1.1': f }).cycles[0]!.status).toBe('verified');
  });
  it('treats HOLD as a verified-intent hold and ignores duplicates and flags gaps', () => {
    const out = run(
      [commit(1, '1700000000.000000000'), commit(1, '1700000001.000000000'), commit(3, '1700000100.000000000')],
      [post(1, '1700000002.000000000', { action: 'HOLD', status: 'none', txId: undefined, amountIn: undefined, amountOut: undefined })],
      {},
    );
    expect(out.cycles[0]!.status).toBe('hold');
    expect(out.anomalies.join(' ')).toMatch(/duplicate commit for seq 1/);
    expect(out.anomalies.join(' ')).toMatch(/gap in seq/);
  });
  it('flags spec changes inside one topic', () => {
    const out = run([commit(1, '1.000000000'), commit(2, '2.000000000', { specHash: H('e') })], [], {});
    expect(out.summary.specConsistent).toBe(false);
  });
});

describe('compareTs', () => {
  it('compares full nanosecond precision', () => {
    expect(compareTs('5.000000001', '5.000000002')).toBe(-1);
    expect(compareTs('5.1', '5.100000000')).toBe(0);
    expect(compareTs('10.0', '9.999999999')).toBe(1);
  });
});
