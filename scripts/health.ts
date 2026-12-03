import { RunLog, loadDotEnv } from './lib/runlog';
import { runHealth } from './lib/health';

loadDotEnv();
const log = new RunLog('health');
await runHealth(log);
log.finish();
