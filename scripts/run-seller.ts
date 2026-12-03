import { createLogger, describeError, parseEnv } from '@sealededge/core';
import { SellerEnv, createSellerRuntime, startSellerLoop } from '@sealededge/agents';
import { loadDotEnv } from './lib/runlog';

loadDotEnv();
const log = createLogger('seller');
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { error: describeError(e) }));

const rt = await createSellerRuntime(parseEnv(SellerEnv), log);
log.info('seller started', { sellerId: rt.ctx.sellerId, topic: rt.ctx.topicId, specHash: rt.ctx.specHash, intervalSec: rt.ctx.spec.intervalSec });
const loop = startSellerLoop(rt.ctx, rt.deps);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void loop.stop().then(() => process.exit(0)));
