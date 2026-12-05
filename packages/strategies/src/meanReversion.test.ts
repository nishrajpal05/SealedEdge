import { describe, expect, it } from 'vitest';
import { canonicalize, hashOf, type CommitMessage, type Snapshot } from '@sealededge/core';
import { defaultMeanReversionSpec, getStrategy, replay, specHash } from './index';

const spec = defaultMeanReversionSpec({ poolContractId: '0.0.1', whbarTokenId: '0.0.2', assetTokenId: '0.0.3', assetSymbol: 'USDC', assetDecimals: 6 });
const snap = (prices: number[], assetUnits = '0', seq = 1): Snapshot => ({
  v: 1, sellerId: 'meanrev.x.eth', seq, asOf: 1, assetTokenId: '0.0.3',
  pool: { reserveHbar: '1', reserveAsset: '1' }, prices, position: { hbarTinybar: '10000000000', assetUnits },
});
const decide = getStrategy('mean-reversion').decide;
const dip = [1, 1, 1, 1, 1, 1, 1, 0.97];
const spike = [1, 1, 1, 1, 1, 1, 1, 1.03];

describe('mean reversion', () => {
  it('buys a dip below the mean, sells a spike above it only when holding', () => {
    expect(decide(snap(dip), spec).action).toBe('BUY');
    expect(decide(snap(spike), spec).action).toBe('HOLD');
    expect(decide(snap(spike, '5000000'), spec)).toMatchObject({ action: 'SELL', sizeIn: '5000000' });
  });
  it('opposite of momentum: a rising series is not bought', () => {
    expect(decide(snap([1, 1, 1, 1, 1, 1.01, 1.03, 1.06]), spec).action).not.toBe('BUY');
  });
  it('is deterministic', () => {
    expect(new Set(Array.from({ length: 20 }, () => canonicalize(decide(snap(dip), spec)))).size).toBe(1);
  });
});

describe('replay', () => {
  const make = (prices: number[], seq: number) => {
    const snapshot = snap(prices, '0', seq);
    const decision = decide(snapshot, spec);
    const commit: CommitMessage = { v: 1, t: 'commit', sellerId: 's', seq, snapshotHash: hashOf(snapshot), decisionHash: hashOf(decision), specHash: specHash(spec), ts: 1 };
    return { rec: { seq, snapshot, decision }, commit };
  };
  it('matches an honest history', () => {
    const a = make(dip, 1);
    const b = make(spike, 2);
    const out = replay(spec, [a.rec, b.rec], new Map([[1, a.commit], [2, b.commit]]));
    expect(out).toMatchObject({ matched: 2, mismatched: 0 });
  });
  it('flags a decision the spec would not have produced, even if its hash was committed', () => {
    const a = make(dip, 1);
    const cheated = { ...a.rec.decision, action: 'SELL' as const, sizeIn: '1', inAsset: '0.0.3' };
    const commit = { ...a.commit, decisionHash: hashOf(cheated) };
    const row = replay(spec, [{ ...a.rec, decision: cheated }], new Map([[1, commit]])).rows[0]!;
    expect(row.decisionHashOk).toBe(true);
    expect(row.reproduced).toBe(false);
    expect(row.match).toBe(false);
  });
  it('flags tampered snapshots, wrong spec hash, and uncommitted records', () => {
    const a = make(dip, 1);
    const tampered = { ...a.rec, snapshot: { ...a.rec.snapshot, prices: [...dip.slice(0, -1), 0.5] } };
    expect(replay(spec, [tampered], new Map([[1, a.commit]])).rows[0]!.snapshotHashOk).toBe(false);
    expect(replay(spec, [a.rec], new Map([[1, { ...a.commit, specHash: 'f'.repeat(64) }]])).rows[0]!.specHashOk).toBe(false);
    expect(replay(spec, [a.rec], new Map()).rows[0]!.committed).toBe(false);
  });
});
