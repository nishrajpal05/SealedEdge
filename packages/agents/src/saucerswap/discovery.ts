import { z } from 'zod';
import { fetchJson } from '@sealededge/core';
import { impactBps } from './math';

const Token = z.object({ id: z.string(), symbol: z.string(), decimals: z.number() }).passthrough();
const Pool = z
  .object({ contractId: z.string(), tokenA: Token, tokenB: Token, tokenReserveA: z.string(), tokenReserveB: z.string() })
  .passthrough();
const Pools = z.array(Pool);

/** Testnet WHBAR HTS token (SaucerSwap docs, Contract Deployments). Matched by id: look-alike tokens also use the symbol 'HBAR'. */
export const TESTNET_WHBAR_TOKEN_ID = '0.0.15058';

export interface DiscoveredPool {
  poolContractId: string;
  whbarTokenId: string;
  assetTokenId: string;
  assetSymbol: string;
  assetDecimals: number;
  reserveHbar: bigint;
  reserveAsset: bigint;
}

export interface DiscoveryOptions {
  apiUrl: string;
  apiKey?: string;
  minLiquidityHbar: number;
  /** Force a pool by contract id. */
  poolContractId?: string;
  /** Reference trade used to reject pools that cannot be traded (dust on one side). */
  tradeHbar?: number;
  maxImpactBps?: number;
  stableSymbols?: RegExp;
}

export interface DiscoveryResult {
  pool: DiscoveredPool;
  /** One-line explanation, always shown to the operator. */
  note: string;
}

export async function fetchHbarPools(opts: Pick<DiscoveryOptions, 'apiUrl' | 'apiKey'> & { whbarTokenId?: string }): Promise<DiscoveredPool[]> {
  const pools = await fetchJson(`${opts.apiUrl.replace(/\/$/, '')}/pools`, Pools, {
    call: 'saucerswap.api.pools',
    headers: opts.apiKey ? { 'x-api-key': opts.apiKey } : {},
  });
  const whbarId = opts.whbarTokenId ?? TESTNET_WHBAR_TOKEN_ID;
  const out: DiscoveredPool[] = [];
  for (const p of pools ?? []) {
    const aIsW = p.tokenA.id === whbarId;
    const bIsW = p.tokenB.id === whbarId;
    if (aIsW === bIsW) continue; // need exactly one WHBAR side
    const [w, asset, wRes, aRes] = aIsW ? [p.tokenA, p.tokenB, p.tokenReserveA, p.tokenReserveB] : [p.tokenB, p.tokenA, p.tokenReserveB, p.tokenReserveA];
    out.push({
      poolContractId: p.contractId,
      whbarTokenId: w.id,
      assetTokenId: asset.id,
      assetSymbol: asset.symbol,
      assetDecimals: asset.decimals,
      reserveHbar: BigInt(wRes),
      reserveAsset: BigInt(aRes),
    });
  }
  return out.sort((a, b) => (a.reserveHbar > b.reserveHbar ? -1 : a.reserveHbar < b.reserveHbar ? 1 : 0));
}

/** Most liquid tradeable HBAR/stablecoin pool above the liquidity floor; otherwise the most liquid tradeable HBAR pair. */
export function choosePool(pools: DiscoveredPool[], opts: DiscoveryOptions): DiscoveryResult {
  const floor = BigInt(Math.round(opts.minLiquidityHbar * 1e8));
  const tradeHbar = opts.tradeHbar ?? 5;
  const maxImpact = opts.maxImpactBps ?? 100;
  const tradeIn = BigInt(Math.round(tradeHbar * 1e8));
  const tradeable = (p: DiscoveredPool): boolean => p.reserveAsset > 0n && impactBps(tradeIn, p.reserveHbar, p.reserveAsset) <= maxImpact;

  if (opts.poolContractId) {
    const forced = pools.find((p) => p.poolContractId === opts.poolContractId);
    if (!forced) throw new Error(`pool ${opts.poolContractId} is not a WHBAR pair on the SaucerSwap API`);
    if (forced.reserveHbar < floor) throw new Error(`pool ${forced.poolContractId} has ${Number(forced.reserveHbar) / 1e8} HBAR liquidity, below minimum ${opts.minLiquidityHbar}`);
    if (!tradeable(forced)) throw new Error(`pool ${forced.poolContractId} cannot absorb a ${tradeHbar} HBAR trade within ${maxImpact}bps (asset reserve ${forced.reserveAsset})`);
    return { pool: forced, note: `using configured pool ${forced.poolContractId} (HBAR/${forced.assetSymbol})` };
  }
  const liquid = pools.filter((p) => p.reserveHbar >= floor && tradeable(p));
  const stable = opts.stableSymbols ?? /^(USDC|USDT|DAI|USD|axlUSDC)/i;
  const stableHit = liquid.find((p) => stable.test(p.assetSymbol));
  if (stableHit) return { pool: stableHit, note: `picked most liquid HBAR/stablecoin pool: HBAR/${stableHit.assetSymbol} (${stableHit.poolContractId})` };
  const any = liquid[0];
  if (!any) throw new Error(`no tradeable HBAR pool has at least ${opts.minLiquidityHbar} HBAR of liquidity (${pools.length} WHBAR pools found)`);
  return { pool: any, note: `no HBAR/stablecoin pool above ${opts.minLiquidityHbar} HBAR; FELL BACK to most liquid HBAR pair: HBAR/${any.assetSymbol} (${any.poolContractId})` };
}
