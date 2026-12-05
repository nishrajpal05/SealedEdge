import { describe, expect, it } from 'vitest';
import { impactBps, minOut, priceHbarPerAsset, quoteOut } from './math';

describe('saucerswap math', () => {
  it('matches the Uniswap V2 formula', () => {
    // 1000 in, reserves 100000/200000: 1000*997*200000 / (100000*1000 + 1000*997) = 1994.0...
    expect(quoteOut(1000n, 100_000n, 200_000n)).toBe(1974n);
  });
  it('slippage floor', () => {
    expect(minOut(10_000n, 100)).toBe(9_900n);
  });
  it('price impact grows with size', () => {
    const small = impactBps(1_000n, 1_000_000n, 1_000_000n);
    const big = impactBps(100_000n, 1_000_000n, 1_000_000n);
    expect(small).toBeLessThan(big);
    expect(big).toBeGreaterThan(800);
  });
  it('price in HBAR per whole asset token', () => {
    // 1000 HBAR vs 125 USDC (6 dp) => 8 HBAR per USDC
    expect(priceHbarPerAsset(100_000_000_000n, 125_000_000n, 6)).toBe(8);
  });
});
