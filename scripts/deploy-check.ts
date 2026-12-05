import { RunLog, loadDotEnv } from './lib/runlog';
import { checkDeployment, runHealth } from './lib/health';

loadDotEnv();
const log = new RunLog('deploy-check');
const api = (process.env.DEPLOY_API_URL || process.argv[2]) ?? '';
const web = (process.env.DEPLOY_WEB_URL || process.argv[3]) ?? '';

await runHealth(log);
if (!api) log.check('DEPLOY_API_URL set (or pass as first argument)', false, 'e.g. pnpm deploy:check https://sealededge-api.onrender.com https://sealededge.vercel.app');
else await checkDeployment(log, api.replace(/\/$/, ''), web?.replace(/\/$/, ''), web ? new URL(web).origin : undefined);
log.finish();
