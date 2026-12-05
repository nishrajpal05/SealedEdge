import { z } from 'zod';
const optionalString = z.preprocess((v) => v === '' ? undefined : v, z.string().optional());
const optionalEntityId = z.preprocess((v) => v === '' ? undefined : v, z.string().regex(/^\d+\.\d+\.\d+$/).optional());

const FallbackSeller = z.object({
  name: z.string(),
  topicId: z.string().regex(/^\d+\.\d+\.\d+$/),
  accountId: z.string().regex(/^\d+\.\d+\.\d+$/),
  assetTokenId: z.string().regex(/^\d+\.\d+\.\d+$/),
  capitalHbar: z.number().positive().default(20),
  band: z.object({ maxDrawdownPct: z.number(), maxPositionPct: z.number() }).default({ maxDrawdownPct: 20, maxPositionPct: 75 }),
  endpoint: z.string().url().optional(),
});
export type FallbackSeller = z.input<typeof FallbackSeller>;

export const ApiEnv = z.object({
  PORT: z.coerce.number().default(8787),
  MIRROR_URL: z.string().url().default('https://testnet.mirrornode.hedera.com'),
  SEPOLIA_RPC_URL: optionalString.pipe(z.string().url().optional()),
  ENS_ROOT_NAME: z.string().min(3),
  /** Asset token of the traded pair (from config/specs/*.json) for sellers read from ENS. */
  ASSET_TOKEN_ID: optionalEntityId,
  ENS_FROM_BLOCK: z.coerce.number().default(0),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  /** Permit seller endpoints on localhost / private networks (development only). */
  ALLOW_LOCAL_ENDPOINTS: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  CACHE_TTL_MS: z.coerce.number().default(15_000),
  RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(120),
  /** JSON array used only when ENS is unreachable or not yet set up; responses are labelled "env-fallback". */
  API_SELLERS_FALLBACK: z
    .preprocess((v) => v === '' ? undefined : v, z.string().optional())
    .transform((s, ctx): FallbackSeller[] => {
      if (!s) return [];
      try {
        return z.array(FallbackSeller).parse(JSON.parse(s));
      } catch {
        ctx.addIssue({ code: 'custom', message: 'must be a JSON array of {name, topicId, accountId, assetTokenId}' });
        return z.NEVER;
      }
    }),
});
export type ApiEnv = z.infer<typeof ApiEnv>;
