import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { hashOf, parseEnv, verifySeller, createLogger } from '@sealededge/core';
import { collectVerifyInput } from '@sealededge/hedera';
import { DriverEnv, SellerEnv, assertAccountHbarBalance, sellerEnvFor, createDriverRuntime, createSellerRuntime, startDriverLoop, startSellerLoop, readSpecFile, type CycleOutcome, type CircuitBreakerVenue } from '@sealededge/agents';
import { RunLog, loadDotEnv } from './lib/runlog';
import { MirrorClient } from '@sealededge/hedera';
import { parseSpec } from '@sealededge/strategies';
import { SoakStatusPublisher } from './lib/soak-status';

loadDotEnv();
const log = new RunLog('soak');
const dashboard = new SoakStatusPublisher();
let dashboardChecks: { name: string; passed: boolean; detail: string }[] = [];
let dashboardWriteWarned = false;
function publish(patch: Parameters<SoakStatusPublisher['update']>[0], event?: Parameters<SoakStatusPublisher['update']>[1]): void {
  void dashboard.update(patch, event).catch(() => {
    if (!dashboardWriteWarned) {
      dashboardWriteWarned = true;
      log.info('live dashboard status could not be written; soak continues and terminal log remains available');
    }
  });
}
function check(name: string, passed: boolean, detail = ''): void {
  log.check(name, passed, detail);
  dashboardChecks = [...dashboardChecks, { name, passed, detail }].slice(-24);
  publish({ checks: dashboardChecks }, { level: passed ? 'pass' : 'fail', message: `${name}${detail ? `: ${detail}` : ''}` });
}
async function finish(passed: boolean, error: string | null = null): Promise<never> {
  await dashboard.update({ state: passed ? 'passed' : 'failed', error }, { level: passed ? 'pass' : 'fail', message: passed ? 'Soak finished; review the checks below.' : error ?? 'Soak stopped before completion.' }).catch(() => undefined);
  return log.finish();
}
const SoakEnv = z.object({ SOAK_MINUTES: z.coerce.number().positive().default(60), SOAK_MIN_TRADES: z.coerce.number().int().default(3) });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main() {
  await dashboard.update({ state: 'starting', startedAt: Date.now(), durationMinutes: null, expectedCycles: null, completedCycles: 0, driverCycles: 0, driverTrades: 0, latestCycle: null, checks: [], error: null }, { level: 'info', message: 'Soak started; validating local configuration.' });
  const soak = await log.step('soak config', async () => parseEnv(SoakEnv));
  const sellerEnv = await log.step('seller env', async () => parseEnv(SellerEnv, sellerEnvFor('MOMENTUM')));
  const driverEnv = await log.step('driver env', async () => parseEnv(DriverEnv));
  if (!soak || !sellerEnv || !driverEnv) return finish(false, 'Configuration validation failed. See the soak terminal log.');

  const preflight = await log.step('mirror balance preflight', async () => {
    const mirror = new MirrorClient(sellerEnv.MIRROR_URL);
    const spec = parseSpec(readSpecFile(sellerEnv.SPEC_PATH));
    const sellerMin = spec.sizing.hbarPerTrade + Number(spec.params.minHbarReserve ?? 0) + 20;
    const [sellerBalance, driverBalance] = await Promise.all([
      assertAccountHbarBalance(mirror, sellerEnv.SELLER_ID, sellerMin, `pnpm topup SELLER_MOMENTUM ${Math.ceil(sellerMin)}`),
      assertAccountHbarBalance(mirror, driverEnv.DRIVER_ID, 60, 'pnpm topup DRIVER 60'),
    ]);
    return `seller ${sellerBalance.toFixed(2)} HBAR (min ${sellerMin}); driver ${driverBalance.toFixed(2)} HBAR (min 60)`;
  });
  if (!preflight) return finish(false, 'Balance preflight failed. See the soak terminal log.');
  await dashboard.update({}, { level: 'pass', message: 'Balance preflight passed; preparing seller and driver runtimes.' });

  const quiet = createLogger('soak', {}, (l) => log.info(l));
  const seller = await log.step('seller runtime (pool + router verified on-chain)', async () => createSellerRuntime(sellerEnv, quiet));
  const driver = await log.step('driver runtime', async () => createDriverRuntime(driverEnv, quiet));
  if (!seller || !driver) return finish(false, 'Seller or driver startup failed. See the soak terminal log.');
  await dashboard.update({}, { level: 'pass', message: 'Pool and router checks passed; both runtimes are ready.' });

  const outcomes: CycleOutcome[] = [];
  const driverOutcomes: { side: string; status: string; note?: string }[] = [];
  const expected = Math.floor((soak.SOAK_MINUTES * 60) / seller.ctx.spec.intervalSec);
  dashboardChecks = [];
  await dashboard.update({ state: 'running', durationMinutes: soak.SOAK_MINUTES, expectedCycles: expected }, { level: 'info', message: `Live run started: ${soak.SOAK_MINUTES} minutes; target about ${expected} seller cycles.` });
  log.info(`running ${soak.SOAK_MINUTES} min: seller every ${seller.ctx.spec.intervalSec}s, driver every ${driverEnv.DRIVER_INTERVAL_SEC}s (${driverEnv.DRIVER_WAVE_SEC}s waves)`);
  const sLoop = startSellerLoop(seller.ctx, seller.deps, (o) => {
    outcomes.push(o);
    log.info(`cycle #${o.seq} ${o.action} swap=${o.swap.status} momentumBps=${o.momentumBps}`);
    publish({ completedCycles: outcomes.length, latestCycle: { seq: o.seq, action: o.action, swapStatus: o.swap.status, momentumBps: o.momentumBps, note: o.swap.note ?? null } }, { level: o.swap.status === 'failed' ? 'fail' : 'info', message: `Seller cycle #${o.seq}: ${o.action}, ${o.swap.status}${o.momentumBps === null ? '' : `, momentum ${o.momentumBps} bps`}` });
  });
  const dLoop = startDriverLoop(driver.venue, driver.cfg, quiet, (o) => {
    driverOutcomes.push(o);
    publish({ driverCycles: driverOutcomes.length, driverTrades: driverOutcomes.filter((x) => x.status === 'executed').length }, { level: o.status === 'failed' ? 'fail' : 'info', message: `Driver ${o.side}: ${o.status}${o.note ? ` (${o.note})` : ''}` });
  });
  await sleep(soak.SOAK_MINUTES * 60_000);
  await Promise.all([dLoop.stop(), sLoop.stop()]);
  await dashboard.update({ state: 'verifying' }, { level: 'info', message: 'Trading loops stopped; waiting for Mirror Node verification.' });
  log.info('stopped loops; letting the mirror node settle');
  await sleep(10_000);

  // ---- verification against the real chain ----
  const topicId = seller.ctx.topicId;
  const records = await seller.store.all();
  const input = await log.step('read topic + transactions from mirror node', async () =>
    collectVerifyInput(seller.mirror, { topicId, accountId: sellerEnv.SELLER_ID, assetTokenId: seller.ctx.spec.pair.assetTokenId }),
  );
  if (!input) return finish(false, 'Mirror Node verification could not be completed.');
  const out = verifySeller(input);
  const s = out.summary;

  check('commits landed for >= 90% of expected cycles', s.cycles >= expected * 0.9, `${s.cycles} of ~${expected}`);
  check('every cycle has a real HCS consensus timestamp', out.cycles.every((c) => c.commitTs !== null));
  check('no failed verification', s.failed === 0, `${s.verified} verified, ${s.failed} failed, ${s.pending} pending, ${s.held} hold`);
  check('every executed trade committed before execution', s.executed > 0 && s.preCommitRatio === 1, `${s.executed} executed`);
  check('every executed trade matches its on-chain transaction', s.executionMatchRatio === 1);
  const buys = out.cycles.filter((c) => c.action === 'BUY' && c.status === 'verified').length;
  const sells = out.cycles.filter((c) => c.action === 'SELL' && c.status === 'verified').length;
  check(`>= ${soak.SOAK_MIN_TRADES} real trades incl. a BUY and a SELL`, buys + sells >= soak.SOAK_MIN_TRADES && buys > 0 && sells > 0, `${buys} BUY, ${sells} SELL`);
  check('spec hash constant across all commits', s.specConsistent && s.specHashes[0] === seller.ctx.specHash);
  check('no pending post-trade records', (await seller.store.pendingPosttrades()).length === 0);
  check('no seq gaps or duplicates', out.anomalies.length === 0, out.anomalies.join('; '));

  // private store vs chain (verify every on-chain commit on the active topic and every cycle from this soak run)
  const commitBySeq = new Map(input.commits.map((c) => [c.msg.seq, c.msg]));
  const recordBySeq = new Map(records.map((r) => [r.seq, r]));
  const mismatched = input.commits.filter(({ msg: c }) => {
    const r = recordBySeq.get(c.seq);
    return !r || hashOf(r.snapshot) !== c.snapshotHash || hashOf(r.decision) !== c.decisionHash;
  });
  const missingFromChain = outcomes.filter((o) => !commitBySeq.has(o.seq)).map((o) => o.seq);
  check(
    'stored snapshot+decision hash matches on-chain commits (all topic cycles)',
    mismatched.length === 0 && missingFromChain.length === 0,
    mismatched.length || missingFromChain.length
      ? `store/chain mismatch=${mismatched.map((c) => c.msg.seq).join(',') || 'none'} missing=${missingFromChain.join(',') || 'none'}`
      : `${input.commits.length} topic commits verified`,
  );

  // tamper detection, using a real traded record from the active topic when available
  const topicRecords = records.filter((r) => commitBySeq.has(r.seq));
  const sample = topicRecords.find((r) => r.decision.action !== 'HOLD') ?? topicRecords[0];
  if (sample) {
    const chain = commitBySeq.get(sample.seq)!;
    const badDecision = { ...sample.decision, action: sample.decision.action === 'BUY' ? 'SELL' : 'BUY' };
    const badSnapshot = { ...sample.snapshot, prices: [...sample.snapshot.prices.slice(0, -1), sample.snapshot.prices[sample.snapshot.prices.length - 1]! * 1.0001] };
    check('TAMPER: altered decision is detected', hashOf(badDecision) !== chain.decisionHash);
    check('TAMPER: altered snapshot is detected', hashOf(badSnapshot) !== chain.snapshotHash);
    const forged = structuredClone(input);
    const post = forged.postTrades.find((p) => p.msg.seq === sample.seq && p.msg.status === 'executed');
    if (post) {
      post.msg.amountOut = (BigInt(post.msg.amountOut ?? '0') + 1000n).toString();
      const res = verifySeller(forged).cycles.find((c) => c.seq === sample.seq);
      check('TAMPER: forged post-trade amounts are detected', res?.status === 'failed');
    }
    writeFileSync(`${log.file}.sample-record.json`, JSON.stringify({ seq: sample.seq, note: 'paste {snapshot, decision} into the verifier "Check a record" box; tampered copy must fail', snapshot: sample.snapshot, decision: sample.decision, tamperedDecision: badDecision }, null, 2));
    log.info(`sample record for the verifier UI: ${log.file}.sample-record.json`);
  }

  const buyBlockedBalance = outcomes.filter((o) => o.action === 'BUY' && /insufficient.*balance|INSUFFICIENT_PAYER_BALANCE/i.test(o.swap.note ?? '')).length + driverOutcomes.filter((o) => o.side === 'BUY' && /insufficient.*balance|INSUFFICIENT_PAYER_BALANCE/i.test(o.note ?? '')).length;
  const failuresByStatus = [...outcomes.map((o) => o.swap), ...driverOutcomes].filter((o) => o.status === 'failed').reduce<Record<string, number>>((counts, o) => {
    const status = /INSUFFICIENT_PAYER_BALANCE/i.test(o.note ?? '') ? 'INSUFFICIENT_PAYER_BALANCE' : (o.note ?? 'unknown').split(':')[0]!;
    counts[status] = (counts[status] ?? 0) + 1; return counts;
  }, {});
  const sellerTrips = (seller.deps.venue as CircuitBreakerVenue).trippedSides;
  const driverTrips = driver.venue.trippedSides;
  log.info(`soak diagnostics: BUY blocked by balance=${buyBlockedBalance}; swap failures=${JSON.stringify(failuresByStatus)}; circuit-breaker trips=${JSON.stringify({ seller: sellerTrips, driver: driverTrips })}`);
  check('zero-trade diagnostic counts reported', true, `buy-blocked-balance=${buyBlockedBalance}; failures=${JSON.stringify(failuresByStatus)}; trips=${sellerTrips.length + driverTrips.length}`);
  const bps = outcomes.map((o) => o.momentumBps).filter((x): x is number => x !== null);
  if (bps.length) log.info(`momentumBps observed: min ${Math.min(...bps)}, max ${Math.max(...bps)} (entry/exit thresholds in the spec: ${seller.ctx.spec.params.entryBps}/${seller.ctx.spec.params.exitBps}). If too few trades, lower thresholds or raise DRIVER_TRADE_HBAR, then re-run on a fresh topic (setup:accounts --new-topic).`);
  await finish(dashboardChecks.every((c) => c.passed), dashboardChecks.some((c) => !c.passed) ? 'One or more final verification checks failed.' : null);
}

process.on('unhandledRejection', (e) => {
  log.check('unhandled rejection', false, String(e));
  publish({ state: 'failed', error: String(e).slice(0, 240) }, { level: 'fail', message: `Unhandled rejection: ${String(e)}` });
});
main().catch((e) => {
  log.check('unexpected error', false, String(e));
  void finish(false, String(e).slice(0, 240));
});
