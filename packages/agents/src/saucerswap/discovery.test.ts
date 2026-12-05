import { describe, expect, it } from 'vitest';
import { choosePool, type DiscoveredPool } from './discovery';

const pool = (id: string, symbol: string, hbar: number, assetRaw = 1_000_000_000_000n): DiscoveredPool => ({
  poolContractId: id, whbarTokenId: '0.0.2', assetTokenId: `0.0.${id.split('.')[2]}`, assetSymbol: symbol, assetDecimals: 6, reserveHbar: BigInt(hbar) * 100_000_000n, reserveAsset: assetRaw,
});
const base = { apiUrl: 'x', minLiquidityHbar: 1000 };

describe('choosePool', () => {
  it('skips dust pools where a trade rounds to zero output', () => {
    const dust = pool('0.0.99', 'USDC', 9_000_000, 3n);
    const r = choosePool([dust, pool('0.0.11', 'USDC', 5_000)], base);
    expect(r.pool.poolContractId).toBe('0.0.11');
  });
  const pools = [pool('0.0.10', 'SAUCE', 50_000), pool('0.0.11', 'USDC', 5_000), pool('0.0.12', 'USDT', 200)];
  it('prefers the most liquid stablecoin pool above the floor', () => {
    const r = choosePool(pools, base);
    expect(r.pool.poolContractId).toBe('0.0.11');
    expect(r.note).toMatch(/stablecoin/);
  });
  it('falls back to the most liquid pair and says so', () => {
    const r = choosePool(pools, { ...base, minLiquidityHbar: 10_000 });
    expect(r.pool.assetSymbol).toBe('SAUCE');
    expect(r.note).toMatch(/FELL BACK/);
  });
  it('fails clearly when nothing meets the minimum', () => {
    expect(() => choosePool(pools, { ...base, minLiquidityHbar: 1_000_000 })).toThrow(/no tradeable HBAR pool/);
  });
  it('honours a forced pool but still enforces the minimum', () => {
    expect(choosePool(pools, { ...base, poolContractId: '0.0.10' }).pool.assetSymbol).toBe('SAUCE');
    expect(() => choosePool(pools, { ...base, poolContractId: '0.0.12' })).toThrow(/below minimum/);
    expect(() => choosePool([pool('0.0.99', 'USDC', 9_000_000, 3n)], { ...base, poolContractId: '0.0.99' })).toThrow(/cannot absorb/);
  });
});
