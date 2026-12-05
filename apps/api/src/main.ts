import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createLogger, describeError, parseEnv, SoakStatus } from '@sealededge/core';
import { MirrorClient } from '@sealededge/hedera';
import { createApp } from './app';
import { ApiEnv } from './config';
import { createSellerDirectory } from './sellers';

// The filtered pnpm command runs with apps/api as cwd; load the repo-root file without printing it.
const rootEnv = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const soakStatusPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../logs/soak-status.json');

const log = createLogger('api');
process.on('unhandledRejection', (err) => log.error('unhandledRejection', { error: describeError(err) }));
process.on('uncaughtException', (err) => log.error('uncaughtException', { error: describeError(err) }));

const env = parseEnv(ApiEnv);
const directory = createSellerDirectory({ rpcUrl: env.SEPOLIA_RPC_URL, root: env.ENS_ROOT_NAME, fromBlock: env.ENS_FROM_BLOCK, fallback: env.API_SELLERS_FALLBACK, assetTokenId: env.ASSET_TOKEN_ID });
const mirror = new MirrorClient(env.MIRROR_URL);
const app = createApp({
  directory,
  mirror,
  corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  cacheTtlMs: env.CACHE_TTL_MS,
  allowLocalEndpoints: env.ALLOW_LOCAL_ENDPOINTS,
  rateLimitPerMin: env.RATE_LIMIT_PER_MIN,
  checkReady: async () => {
    await mirror.account('0.0.2');
    const sellers = await directory.list();
    return { ok: true, details: { mirror: 'ok', sellers: String(sellers.length) } };
  },
  getSoakStatus: async () => {
    try {
      return SoakStatus.parse(JSON.parse(await readFile(soakStatusPath, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return SoakStatus.parse({ state: 'idle', startedAt: null, updatedAt: Date.now(), durationMinutes: null,
          expectedCycles: null, completedCycles: 0, driverCycles: 0, driverTrades: 0, latestCycle: null, events: [], checks: [], error: null });
      }
      throw error;
    }
  },
});
serve({ fetch: app.fetch, port: env.PORT }, (info) => log.info('api listening', { port: info.port }));
