import { z } from 'zod';
import { fetchJson } from '@sealededge/core';

const Token = z.object({ id: z.string(), symbol: z.string(), decimals: z.number() }).passthrough();
const Pool = z
  .object({ contractId: z.string(), tokenA: Token, tokenB: Token, tokenReserveA: z.string(), tokenReserveB: z.string() })
  .passthrough();
const Pools = z.array(Pool);
const HBAR_SIDE = /^W?HBAR$/;
export interface DiscoveredPool {
  poolContractId: string;
  whbarTokenId: string;
  assetTokenId: string;
  assetSymbol: string;
  assetDecimals: number;
  reserveHbar: bigint;
}

export interface DiscoveryOptions {
  apiUrl: string;
  apiKey?: string;
  minLiquidityHbar: number;

  poolContractId?: string;
  stableSymbols?: RegExp;
}

export interface DiscoveryResult {
  pool: DiscoveredPool;

  note: string;
}

export async function fetchHbarPools(opts: Pick<DiscoveryOptions, 'apiUrl' | 'apiKey'>): Promise<DiscoveredPool[]> {
  const pools = await fetchJson(`${opts.apiUrl.replace(/\/$/, '')}/pools`, Pools, {
    call: 'saucerswap.api.pools',
    headers: opts.apiKey ? { 'x-api-key': opts.apiKey } : {},
  });
  const out: DiscoveredPool[] = [];
  for (const p of pools ?? []) {
    const aIsW = HBAR_SIDE.test(p.tokenA.symbol);
    const bIsW = HBAR_SIDE.test(p.tokenB.symbol);
    if (aIsW === bIsW) continue; // need exactly one WHBAR side
    const [w, asset, wRes] = aIsW ? [p.tokenA, p.tokenB, p.tokenReserveA] : [p.tokenB, p.tokenA, p.tokenReserveB];
    out.push({
      poolContractId: p.contractId,
      whbarTokenId: w.id,
      assetTokenId: asset.id,
      assetSymbol: asset.symbol,
      assetDecimals: asset.decimals,
      reserveHbar: BigInt(wRes),
    });
  }
  return out.sort((a, b) => (a.reserveHbar > b.reserveHbar ? -1 : a.reserveHbar < b.reserveHbar ? 1 : 0));
}


export function choosePool(pools: DiscoveredPool[], opts: DiscoveryOptions): DiscoveryResult {
  const floor = BigInt(Math.round(opts.minLiquidityHbar * 1e8));
  if (opts.poolContractId) {
    const forced = pools.find((p) => p.poolContractId === opts.poolContractId);
    if (!forced) throw new Error(`pool ${opts.poolContractId} is not an HBAR pair on the SaucerSwap API`);
    if (forced.reserveHbar < floor) throw new Error(`pool ${forced.poolContractId} has ${Number(forced.reserveHbar) / 1e8} HBAR liquidity, below minimum ${opts.minLiquidityHbar}`);
    return { pool: forced, note: `using configured pool ${forced.poolContractId} (HBAR/${forced.assetSymbol})` };
  }
  const liquid = pools.filter((p) => p.reserveHbar >= floor);
  const stable = opts.stableSymbols ?? /^(USDC|USDT|DAI|USD|axlUSDC)/i;
  const stableHit = liquid.find((p) => stable.test(p.assetSymbol));
  if (stableHit) return { pool: stableHit, note: `picked most liquid HBAR/stablecoin pool: HBAR/${stableHit.assetSymbol} (${stableHit.poolContractId})` };
  const any = liquid[0];
  if (!any) throw new Error(`no HBAR pool has at least ${opts.minLiquidityHbar} HBAR of liquidity (${pools.length} HBAR pools found)`);
  return { pool: any, note: `no HBAR/stablecoin pool above ${opts.minLiquidityHbar} HBAR; FELL BACK to most liquid HBAR pair: HBAR/${any.assetSymbol} (${any.poolContractId})` };
}
