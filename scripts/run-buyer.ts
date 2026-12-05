import { serve } from '@hono/node-server';
import { createLogger, describeError, parseEnv } from '@sealededge/core';
import { BuyerEnv, createBuyerRuntime, createBuyerServer, runBuyerCycle, startLoop } from '@sealededge/agents';
import { loadDotEnv } from './lib/runlog';

loadDotEnv();
const log = createLogger('buyer');
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { error: describeError(e) }));

const env = parseEnv(BuyerEnv, { ...process.env, BUYER_PORT: process.env.BUYER_PORT ?? process.env.PORT });
const rt = await createBuyerRuntime(env, log);
log.info('buyer started', { mandate: rt.mandateName, intervalSec: env.BUYER_INTERVAL_SEC, llm: Boolean(env.ANTHROPIC_API_KEY) });
const loop = startLoop('buyer', env.BUYER_INTERVAL_SEC * 1000, () => runBuyerCycle(rt.deps), log, (r) => {
  if (r.actions.length) log.info('cycle', { paused: r.paused, allocation: r.allocationSource, actions: r.actions });
});
const app = createBuyerServer({ store: rt.store, mandateName: rt.mandateName, readMandate: rt.mandate, controlToken: env.BUYER_CONTROL_TOKEN, corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean), onKillChange: rt.onKillChange });
serve({ fetch: app.fetch, port: env.BUYER_PORT }, (i) => log.info('buyer status/control listening', { port: i.port }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void loop.stop().then(() => process.exit(0)));
