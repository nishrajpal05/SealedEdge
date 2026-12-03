import { serve } from '@hono/node-server';
import { createLogger, describeError, parseEnv } from '@sealededge/core';
import { MirrorClient } from '@sealededge/hedera';
import { createApp } from './app';
import { ApiEnv } from './config';
import { createSellerDirectory } from './sellers';

const log = createLogger('api');
process.on('unhandledRejection', (err) => log.error('unhandledRejection', { error: describeError(err) }));

const env = parseEnv(ApiEnv);
const app = createApp({
  directory: createSellerDirectory({ rpcUrl: env.SEPOLIA_RPC_URL, root: env.ENS_ROOT_NAME, fromBlock: env.ENS_FROM_BLOCK, fallback: env.API_SELLERS_FALLBACK }),
  mirror: new MirrorClient(env.MIRROR_URL),
  corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim()),
  cacheTtlMs: env.CACHE_TTL_MS,
});
serve({ fetch: app.fetch, port: env.PORT }, (info) => log.info('api listening', { port: info.port }));
