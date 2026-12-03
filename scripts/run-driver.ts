import { createLogger, describeError, parseEnv } from '@sealededge/core';
import { DriverEnv, createDriverRuntime, startDriverLoop } from '@sealededge/agents';
import { loadDotEnv } from './lib/runlog';

loadDotEnv();
const log = createLogger('driver');
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { error: describeError(e) }));

const { venue, cfg } = await createDriverRuntime(parseEnv(DriverEnv), log);
log.info('market driver started (real swaps on SaucerSwap testnet)', { ...cfg });
const loop = startDriverLoop(venue, cfg, log);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void loop.stop().then(() => process.exit(0)));
