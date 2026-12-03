import { z } from 'zod';

const FallbackSeller = z.object({
  name: z.string(),
  topicId: z.string().regex(/^\d+\.\d+\.\d+$/),
  accountId: z.string().regex(/^\d+\.\d+\.\d+$/),
  assetTokenId: z.string().regex(/^\d+\.\d+\.\d+$/),
});
export type FallbackSeller = z.infer<typeof FallbackSeller>;

export const ApiEnv = z.object({
  PORT: z.coerce.number().default(8787),
  MIRROR_URL: z.string().url().default('https://testnet.mirrornode.hedera.com'),
  SEPOLIA_RPC_URL: z.string().url().optional(),
  ENS_ROOT_NAME: z.string().min(3),
  ENS_FROM_BLOCK: z.coerce.number().default(0),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  CACHE_TTL_MS: z.coerce.number().default(15_000),
  API_SELLERS_FALLBACK: z
    .string()
    .optional()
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
