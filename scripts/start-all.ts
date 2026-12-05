import { spawn, type ChildProcess } from 'node:child_process';
import { createLogger, describeError } from '@sealededge/core';
import { loadDotEnv } from './lib/runlog';

loadDotEnv();

/**
 * Single-host supervisor: runs the API and, if configured, the seller(s),
 * buyer and driver as child processes, restarting any that exits with backoff.
 */
const log = createLogger('supervisor');
process.on('unhandledRejection', (e) => log.error('unhandledRejection', { error: describeError(e) }));
process.on('uncaughtException', (e) => log.error('uncaughtException', { error: describeError(e) }));

const has = (...keys: string[]) => keys.every((k) => Boolean(process.env[k]));
const procs: { name: string; cmd: string[]; enabled: boolean }[] = [
  { name: 'api', cmd: ['pnpm', '--filter', '@sealededge/api', 'start'], enabled: true },
  { name: 'driver', cmd: ['pnpm', 'driver'], enabled: has('DRIVER_ID', 'DRIVER_KEY') && process.env.RUN_DRIVER === 'true' },
  { name: 'seller-momentum', cmd: ['pnpm', 'seller', 'momentum'], enabled: has('SELLER_MOMENTUM_ID', 'SELLER_MOMENTUM_KEY', 'SELLER_MOMENTUM_TOPIC_ID') && process.env.RUN_SELLERS !== 'false' },
  { name: 'seller-meanrev', cmd: ['pnpm', 'seller', 'meanrev'], enabled: has('SELLER_MEANREV_ID', 'SELLER_MEANREV_KEY', 'SELLER_MEANREV_TOPIC_ID') && process.env.RUN_SELLERS !== 'false' },
  { name: 'buyer', cmd: ['pnpm', 'buyer'], enabled: has('BUYER_ID', 'BUYER_KEY', 'BUYER_TOPIC_ID', 'BUYER_CONTROL_TOKEN') && process.env.RUN_BUYER !== 'false' },
];

const children = new Map<string, ChildProcess>();
let stopping = false;

function launch(p: (typeof procs)[number], attempt = 0): void {
  const started = Date.now();
  const child = spawn(p.cmd[0]!, p.cmd.slice(1), {
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });
  children.set(p.name, child);
  log.info('started', { name: p.name, pid: child.pid });
  child.on('exit', (code, signal) => {
    children.delete(p.name);
    if (stopping) return;
    const healthyRun = Date.now() - started > 60_000;
    const next = healthyRun ? 0 : attempt + 1;
    const delay = Math.min(60_000, 2_000 * 2 ** next);
    log.warn('exited, restarting', { name: p.name, code, signal, delayMs: delay });
    setTimeout(() => launch(p, next), delay);
  });
}

for (const p of procs) {
  if (p.enabled) launch(p);
  else log.info('not started (missing env or disabled)', { name: p.name });
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    stopping = true;
    for (const c of children.values()) c.kill(sig);
    setTimeout(() => process.exit(0), 3_000);
  });
}
