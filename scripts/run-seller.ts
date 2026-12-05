import { serve } from '@hono/node-server';
import { createLogger, describeError, parseEnv } from '@sealededge/core';
import { SellerEnv, assertAccountHbarBalance, createSellerRuntime, readSpecFile, sellerEnvFor, startSellerLoop, type SellerKey } from '@sealededge/agents';
import { loadDotEnv } from './lib/runlog';
import { MirrorClient } from '@sealededge/hedera';
import { parseSpec } from '@sealededge/strategies';

loadDotEnv();
const which = (process.argv[2] ?? 'momentum').toUpperCase() as SellerKey;
if (which !== 'MOMENTUM' && which !== 'MEANREV') throw new Error('usage: pnpm seller [momentum|meanrev]');
const log = createLogger(`seller-${which.toLowerCase()}`);
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { error: describeError(e) }));

const env = parseEnv(SellerEnv, sellerEnvFor(which));
const spec = parseSpec(readSpecFile(env.SPEC_PATH));
try {
  const minimum = spec.sizing.hbarPerTrade + Number(spec.params.minHbarReserve ?? 0) + 20;
  const balance = await assertAccountHbarBalance(new MirrorClient(env.MIRROR_URL), env.SELLER_ID, minimum, 'pnpm topup SELLER_' + which + ' ' + Math.ceil(minimum));
  log.info('PASS balance preflight', { balanceHbar: balance, minimumHbar: minimum });
} catch (err) { log.error('FAIL balance preflight', { error: String((err as Error).message) }); process.exit(1); }
const rt = await createSellerRuntime(env, log);
log.info('seller started', { sellerId: rt.ctx.sellerId, topic: rt.ctx.topicId, specHash: rt.ctx.specHash, intervalSec: rt.ctx.spec.intervalSec, drift: rt.driftMultiplier });
const loop = startSellerLoop(rt.ctx, rt.deps);
serve({ fetch: rt.server.fetch, port: rt.port }, (i) => log.info('paid decision + reveal server listening', { port: i.port }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void loop.stop().then(() => process.exit(0)));
