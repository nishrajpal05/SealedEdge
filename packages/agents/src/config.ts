import { readFileSync } from 'node:fs';
import { z } from 'zod';

const num = (def: number) => z.coerce.number().default(def);
const optionalString = z.preprocess((v) => v === '' ? undefined : v, z.string().optional());
const optionalId = z.preprocess((v) => v === '' ? undefined : v, z.string().regex(/^\d+\.\d+\.\d+$/).optional());
const optionalNumber = z.preprocess((v) => v === '' ? undefined : v, z.coerce.number().optional());

export const VenueEnv = z.object({
  MIRROR_URL: z.string().url().default('https://testnet.mirrornode.hedera.com'),
  SAUCERSWAP_API_URL: z.string().url().default('https://test-api.saucerswap.finance'),
  SAUCERSWAP_API_KEY: optionalString,
  SAUCERSWAP_ROUTER_ID: z.string().regex(/^\d+\.\d+\.\d+$/, 'copy the V1 testnet router contract id from the SaucerSwap docs'),
  SAUCERSWAP_POOL_CONTRACT_ID: optionalId,
  MIN_LIQUIDITY_HBAR: num(1000),
  SLIPPAGE_BPS: num(100),
  MAX_IMPACT_BPS: num(100),
  SWAP_GAS: num(1_200_000),
});

const id = z.string().regex(/^\d+\.\d+\.\d+$/);
const key = z.string().min(32);
const flag = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

export const SellerEnv = VenueEnv.extend({
  ENS_ROOT_NAME: z.string().min(3),
  SPEC_PATH: z.string(),
  DATA_DIR: z.string().default('data'),
  SELLER_ID: id,
  SELLER_KEY: key,
  SELLER_TOPIC_ID: id,
  SELLER_PORT: z.coerce.number().default(8801),
  PRICE_PER_DECISION_HBAR: z.string().regex(/^\d+(\.\d+)?$/).default('0.05'),
  /** TEST MODE: multiplies BUY sizes and ignores the position cap so the seller drifts outside its declared band. */
  SELLER_DRIFT_MULTIPLIER: z.preprocess((v) => v === '' ? undefined : v, z.coerce.number().min(1).optional()),
  REVEAL: flag,
  X402_FACILITATOR_URL: z.preprocess((v) => v === '' ? undefined : v, z.string().url().optional()),
  X402_FEE_PAYER: z.preprocess((v) => v === '' ? undefined : v, id.optional()),
});
export type SellerEnv = z.infer<typeof SellerEnv>;

export type SellerKey = 'MOMENTUM' | 'MEANREV';
export const SELLER_SPEC_PATH: Record<SellerKey, string> = { MOMENTUM: 'config/specs/momentum.json', MEANREV: 'config/specs/meanrev.json' };

/** Maps SELLER_<KEY>_ID / _KEY / _TOPIC_ID / _PORT / _DRIFT_MULTIPLIER / _REVEAL onto the generic SELLER_* / REVEAL names. */
export function sellerEnvFor(which: SellerKey, source: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...source };
  for (const f of ['ID', 'KEY', 'TOPIC_ID', 'PORT', 'DRIFT_MULTIPLIER']) out[`SELLER_${f}`] = source[`SELLER_${which}_${f}`];
  out.REVEAL = source[`SELLER_${which}_REVEAL`] ?? source.REVEAL;
  if (!out.SELLER_PORT && source.PORT) out.SELLER_PORT = source.PORT;
  out.SPEC_PATH = source[`SPEC_PATH_${which}`] ?? SELLER_SPEC_PATH[which];
  return out;
}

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

export const BuyerEnv = VenueEnv.extend({
  SPEC_PATH: z.string().default('config/specs/momentum.json'),
  DATA_DIR: z.string().default('data'),
  ENS_ROOT_NAME: z.string().min(3),
  SEPOLIA_RPC_URL: z.preprocess((v) => v === '' ? undefined : v, z.string().url().optional()),
  ENS_FROM_BLOCK: optionalNumber.pipe(z.number().nonnegative().default(0)),
  BUYER_ID: id,
  BUYER_KEY: key,
  BUYER_TOPIC_ID: id,
  BUYER_MANDATE_NAME: optionalString,
  BUYER_INTERVAL_SEC: num(30),
  BUYER_MIN_TRADE_HBAR: num(0.1),
  BUYER_PORT: num(8810),
  /** Bearer token for the kill switch. Required so the control endpoints cannot be opened by accident. */
  BUYER_CONTROL_TOKEN: z.string().min(16),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  ALLOW_LOCAL_ENDPOINTS: flag,
  BUYER_EDGE_GATE: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
  BUYER_ESTIMATED_SWAP_GAS_HBAR: optionalNumber,
  ANTHROPIC_API_KEY: optionalString,
  LLM_MODEL: z.string().default('claude-haiku-5-5'),
  LLM_MAX_TOKENS: num(600),
  LLM_SPEND_CAP_USD: num(1),
  /** USD per million tokens, used only for the spend cap. Set these to your model's real prices. */
  LLM_PRICE_IN_PER_MTOK: num(1),
  LLM_PRICE_OUT_PER_MTOK: num(5),
});
export type BuyerEnv = z.infer<typeof BuyerEnv>;
