import { createLogger, describeError, parseEnv } from '@sealededge/core';
import { DriverEnv, assertAccountHbarBalance, createDriverRuntime, startDriverLoop } from '@sealededge/agents';
import { loadDotEnv } from './lib/runlog';
import { MirrorClient } from '@sealededge/hedera';

loadDotEnv();
const log = createLogger('driver');
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { error: describeError(e) }));

const env = parseEnv(DriverEnv);
try {
  const balance = await assertAccountHbarBalance(new MirrorClient(env.MIRROR_URL), env.DRIVER_ID, 60, 'pnpm topup DRIVER 60');
  log.info('PASS balance preflight', { balanceHbar: balance, minimumHbar: 60 });
} catch (err) { log.error('FAIL balance preflight', { error: String((err as Error).message) }); process.exit(1); }
const { venue, cfg } = await createDriverRuntime(env, log);
log.info('market driver started (real swaps on SaucerSwap testnet)', { ...cfg });
const loop = startDriverLoop(venue, cfg, log);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void loop.stop().then(() => process.exit(0)));
