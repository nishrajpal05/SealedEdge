import { describe, expect, it } from 'vitest';
import { canonicalize, hashOf, type Snapshot } from '@sealededge/core';
import { defaultMomentumSpec, getStrategy, specHash } from './index';

const spec = defaultMomentumSpec({
  poolContractId: '0.0.1', whbarTokenId: '0.0.2', assetTokenId: '0.0.3', assetSymbol: 'USDC', assetDecimals: 6,
});
const snap = (prices: number[], over: Partial<Snapshot['position']> = {}): Snapshot => ({
  v: 1, sellerId: 'momentum.x.eth', seq: 1, asOf: 1, assetTokenId: '0.0.3',
  pool: { reserveHbar: '100000000000', reserveAsset: '1000000000' },
  prices, position: { hbarTinybar: '10000000000', assetUnits: '0', ...over },
});
const rising = [1, 1, 1, 1, 1, 1.01, 1.03, 1.06];
const falling = [1.06, 1.06, 1.06, 1.06, 1.06, 1.04, 1.02, 1];
const decide = getStrategy('momentum').decide;

describe('momentum', () => {
  it('holds during warmup', () => {
    expect(decide(snap([1, 1.1]), spec)).toMatchObject({ action: 'HOLD', reason: 'warmup' });
  });
  it('buys on upward momentum with fixed HBAR size', () => {
    expect(decide(snap(rising), spec)).toMatchObject({ action: 'BUY', sizeIn: '500000000', inAsset: 'HBAR' });
  });
  it('sells the whole position on downward momentum', () => {
    expect(decide(snap(falling, { assetUnits: '7000000' }), spec)).toMatchObject({ action: 'SELL', sizeIn: '7000000', inAsset: '0.0.3' });
  });
  it('does not sell when flat, and does not buy past the position cap', () => {
    expect(decide(snap(falling), spec).action).toBe('HOLD');
    // 12 tokens * ~1.06 HBAR = 12.7 HBAR held; cap = 20 * 75% = 15 HBAR; +5 would exceed
    expect(decide(snap(rising, { assetUnits: '12000000' }), spec).reason).toBe('buy-blocked-position-cap');
  });
  it('does not buy when HBAR balance is below size plus reserve', () => {
    expect(decide(snap(rising, { hbarTinybar: '800000000' }), spec).reason).toBe('buy-blocked-balance');
  });
  it('is deterministic: identical inputs give byte-identical decisions and hashes (golden)', () => {
    const outs = Array.from({ length: 50 }, () => decide(snap(rising), spec));
    expect(new Set(outs.map((o) => canonicalize(o))).size).toBe(1);
    expect(hashOf(outs[0])).toBe(hashOf(decide(snap(rising), spec)));
    // golden value: fast SMA 1.0333.., slow SMA 1.0125 -> 205.7613 bps
    expect(outs[0]!.metrics.momentumBps).toBe(205.7613);
  });
  it('spec hash is stable and changes with any parameter', () => {
    const h = specHash(spec);
    expect(h).toBe(specHash(JSON.parse(JSON.stringify(spec))));
    expect(specHash({ ...spec, params: { ...spec.params, entryBps: 11 } })).not.toBe(h);
  });
  it('rejects invalid params', () => {
    expect(() => decide(snap(rising), { ...spec, params: { ...spec.params, fastWindow: 9 } })).toThrow();
  });
  it('registers the Phase 2 mean-reversion strategy', () => {
    expect(getStrategy('mean-reversion').type).toBe('mean-reversion');
  });
});
