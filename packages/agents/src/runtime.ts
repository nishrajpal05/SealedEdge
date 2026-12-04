import { createLogger, type Logger } from '@sealededge/core';
import { HederaLedger, MirrorClient, createClient } from '@sealededge/hedera';
import { parseSpec, specHash } from '@sealededge/strategies';
import type { Client } from '@hashgraph/sdk';
import { readSpecFile, type DriverEnv, type SellerEnv } from './config';
import type { DriverConfig } from './driver';
import { SaucerSwapVenue } from './saucerswap/venue';
import { FileSellerStore } from './store';
import type { SellerContext, SellerDeps } from './seller';

export interface SellerRuntime {
  ctx: SellerContext;
  deps: SellerDeps;
  client: Client;
  mirror: MirrorClient;
  store: FileSellerStore;
}

export async function createSellerRuntime(env: SellerEnv, log: Logger = createLogger('seller')): Promise<SellerRuntime> {
  const spec = parseSpec(readSpecFile(env.SPEC_PATH));
  const client = createClient({ accountId: env.SELLER_MOMENTUM_ID, privateKey: env.SELLER_MOMENTUM_KEY });
  const mirror = new MirrorClient(env.MIRROR_URL);
  const venue = await SaucerSwapVenue.create({
    client,
    accountId: env.SELLER_MOMENTUM_ID,
    mirror,
    routerContractId: env.SAUCERSWAP_ROUTER_ID,
    pair: spec.pair,
    slippageBps: env.SLIPPAGE_BPS,
    maxImpactBps: env.MAX_IMPACT_BPS,
    minLiquidityHbar: env.MIN_LIQUIDITY_HBAR,
    gasLimit: env.SWAP_GAS,
    log,
  });
  const store = new FileSellerStore(`${env.DATA_DIR}/seller-${spec.name}-${env.SELLER_MOMENTUM_TOPIC_ID}`);
  return {
    ctx: { sellerId: `${spec.name}.${env.ENS_ROOT_NAME}`, topicId: env.SELLER_MOMENTUM_TOPIC_ID, spec, specHash: specHash(spec) },
    deps: { ledger: new HederaLedger(client, mirror), venue, store, log, now: () => Date.now() },
    client,
    mirror,
    store,
  };
}

export async function createDriverRuntime(env: DriverEnv, log: Logger = createLogger('driver')): Promise<{ venue: SaucerSwapVenue; cfg: DriverConfig; client: Client }> {
  const spec = parseSpec(readSpecFile(env.SPEC_PATH));
  const client = createClient({ accountId: env.DRIVER_ID, privateKey: env.DRIVER_KEY });
  const venue = await SaucerSwapVenue.create({
    client,
    accountId: env.DRIVER_ID,
    mirror: new MirrorClient(env.MIRROR_URL),
    routerContractId: env.SAUCERSWAP_ROUTER_ID,
    pair: spec.pair,
    slippageBps: env.SLIPPAGE_BPS,
    maxImpactBps: env.MAX_IMPACT_BPS,
    minLiquidityHbar: env.MIN_LIQUIDITY_HBAR,
    gasLimit: env.SWAP_GAS,
    log,
  });
  return {
    venue,
    client,
    cfg: { tradeHbar: env.DRIVER_TRADE_HBAR, waveSec: env.DRIVER_WAVE_SEC, intervalSec: env.DRIVER_INTERVAL_SEC, assetDecimals: spec.pair.assetDecimals },
  };
}
