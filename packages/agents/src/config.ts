import { readFileSync } from 'node:fs';
import { z } from 'zod';

const num = (def: number) => z.coerce.number().default(def);
const optionalString = z.preprocess((value) => (value === '' ? undefined : value), z.string().optional());
const optionalId = z.preprocess((value) => (value === '' ? undefined : value), z.string().regex(/^\d+\.\d+\.\d+$/).optional());

export const VenueEnv = z.object({
  MIRROR_URL: z.string().url().default('https://testnet.mirrornode.hedera.com'),
  SAUCERSWAP_API_URL: z.string().url().default('https://test-api.saucerswap.finance'),
  SAUCERSWAP_API_KEY: optionalString,
  SAUCERSWAP_ROUTER_ID: z.string().regex(/^\d+\.\d+\.\d+$/, 'copy the V1 testnet router contract id from the SaucerSwap docs'),
  SAUCERSWAP_POOL_CONTRACT_ID: optionalId,
  MIN_LIQUIDITY_HBAR: num(1000),
  SLIPPAGE_BPS: num(100),
  MAX_IMPACT_BPS: num(100),
  SWAP_GAS: num(600_000),
});

const id = z.string().regex(/^\d+\.\d+\.\d+$/);
const key = z.string().min(32);

export const SellerEnv = VenueEnv.extend({
  ENS_ROOT_NAME: z.string().min(3),
  SPEC_PATH: z.string().default('config/specs/momentum.json'),
  DATA_DIR: z.string().default('data'),
  SELLER_MOMENTUM_ID: id,
  SELLER_MOMENTUM_KEY: key,
  SELLER_MOMENTUM_TOPIC_ID: id,
});
export type SellerEnv = z.infer<typeof SellerEnv>;

export const DriverEnv = VenueEnv.extend({
  SPEC_PATH: z.string().default('config/specs/momentum.json'),
  DRIVER_ID: id,
  DRIVER_KEY: key,
  DRIVER_TRADE_HBAR: num(2),
  DRIVER_WAVE_SEC: num(600),
  DRIVER_INTERVAL_SEC: num(15),
});
export type DriverEnv = z.infer<typeof DriverEnv>;

export function readSpecFile(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}
