import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { hashOf, parseEnv, verifySeller, createLogger } from '@sealededge/core';
import { collectVerifyInput } from '@sealededge/hedera';
import { DriverEnv, SellerEnv, createDriverRuntime, createSellerRuntime, startDriverLoop, startSellerLoop, type CycleOutcome } from '@sealededge/agents';
import { RunLog, loadDotEnv } from './lib/runlog';

loadDotEnv();
const log = new RunLog('soak');
const SoakEnv = z.object({ SOAK_MINUTES: z.coerce.number().positive().default(60), SOAK_MIN_TRADES: z.coerce.number().int().default(3) });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main() {
  const soak = await log.step('soak config', async () => parseEnv(SoakEnv));
  const sellerEnv = await log.step('seller env', async () => parseEnv(SellerEnv));
  const driverEnv = await log.step('driver env', async () => parseEnv(DriverEnv));
  if (!soak || !sellerEnv || !driverEnv) return log.finish();

  const quiet = createLogger('soak', {}, (l) => log.info(l));
  const seller = await log.step('seller runtime (pool + router verified on-chain)', async () => createSellerRuntime(sellerEnv, quiet));
  const driver = await log.step('driver runtime', async () => createDriverRuntime(driverEnv, quiet));
  if (!seller || !driver) return log.finish();

  const outcomes: CycleOutcome[] = [];
  log.info(`running ${soak.SOAK_MINUTES} min: seller every ${seller.ctx.spec.intervalSec}s, driver every ${driverEnv.DRIVER_INTERVAL_SEC}s (${driverEnv.DRIVER_WAVE_SEC}s waves)`);
  const sLoop = startSellerLoop(seller.ctx, seller.deps, (o) => {
    outcomes.push(o);
    log.info(`cycle #${o.seq} ${o.action} swap=${o.swap.status} momentumBps=${o.momentumBps}`);
  });
  const dLoop = startDriverLoop(driver.venue, driver.cfg, quiet);
  await sleep(soak.SOAK_MINUTES * 60_000);
  await Promise.all([dLoop.stop(), sLoop.stop()]);
  log.info('stopped loops; letting the mirror node settle');
  await sleep(10_000);

  // ---- verification against the real chain ----
  const topicId = seller.ctx.topicId;
  const records = await seller.store.all();
  const input = await log.step('read topic + transactions from mirror node', async () =>
    collectVerifyInput(seller.mirror, { topicId, accountId: sellerEnv.SELLER_MOMENTUM_ID, assetTokenId: seller.ctx.spec.pair.assetTokenId }),
  );
  if (!input) return log.finish();
  const out = verifySeller(input);
  const s = out.summary;

  const expected = Math.floor((soak.SOAK_MINUTES * 60) / seller.ctx.spec.intervalSec);
  log.check('commits landed for >= 90% of expected cycles', s.cycles >= expected * 0.9, `${s.cycles} of ~${expected}`);
  log.check('every cycle has a real HCS consensus timestamp', out.cycles.every((c) => c.commitTs !== null));
  log.check('no failed verification', s.failed === 0, `${s.verified} verified, ${s.failed} failed, ${s.pending} pending, ${s.held} hold`);
  log.check('every executed trade committed before execution', s.executed > 0 && s.preCommitRatio === 1, `${s.executed} executed`);
  log.check('every executed trade matches its on-chain transaction', s.executionMatchRatio === 1);
  const buys = out.cycles.filter((c) => c.action === 'BUY' && c.status === 'verified').length;
  const sells = out.cycles.filter((c) => c.action === 'SELL' && c.status === 'verified').length;
  log.check(`>= ${soak.SOAK_MIN_TRADES} real trades incl. a BUY and a SELL`, buys + sells >= soak.SOAK_MIN_TRADES && buys > 0 && sells > 0, `${buys} BUY, ${sells} SELL`);
  log.check('spec hash constant across all commits', s.specConsistent && s.specHashes[0] === seller.ctx.specHash);
  log.check('no pending post-trade records', (await seller.store.pendingPosttrades()).length === 0);
  log.check('no seq gaps or duplicates', out.anomalies.length === 0, out.anomalies.join('; '));

  // private store vs chain
  const commitBySeq = new Map(input.commits.map((c) => [c.msg.seq, c.msg]));
  const mismatched = records.filter((r) => {
    const c = commitBySeq.get(r.seq);
    return !c || hashOf(r.snapshot) !== c.snapshotHash || hashOf(r.decision) !== c.decisionHash;
  });
  log.check('stored snapshot+decision hash to the on-chain commits (all cycles)', mismatched.length === 0, mismatched.length ? `seqs ${mismatched.map((r) => r.seq).join(',')}` : `${records.length} records`);

  // tamper detection, using a real traded record when available
  const sample = records.find((r) => r.decision.action !== 'HOLD') ?? records[0];
  if (sample) {
    const chain = commitBySeq.get(sample.seq)!;
    const badDecision = { ...sample.decision, action: sample.decision.action === 'BUY' ? 'SELL' : 'BUY' };
    const badSnapshot = { ...sample.snapshot, prices: [...sample.snapshot.prices.slice(0, -1), sample.snapshot.prices[sample.snapshot.prices.length - 1]! * 1.0001] };
    log.check('TAMPER: altered decision is detected', hashOf(badDecision) !== chain.decisionHash);
    log.check('TAMPER: altered snapshot is detected', hashOf(badSnapshot) !== chain.snapshotHash);
    const forged = structuredClone(input);
    const post = forged.postTrades.find((p) => p.msg.seq === sample.seq && p.msg.status === 'executed');
    if (post) {
      post.msg.amountOut = (BigInt(post.msg.amountOut ?? '0') * 2n + 1000n).toString();
      const res = verifySeller(forged).cycles.find((c) => c.seq === sample.seq);
      log.check('TAMPER: forged post-trade amounts are detected', res?.status === 'failed');
    }
    writeFileSync(`${log.file}.sample-record.json`, JSON.stringify({ seq: sample.seq, note: 'paste {snapshot, decision} into the verifier "Check a record" box; tampered copy must fail', snapshot: sample.snapshot, decision: sample.decision, tamperedDecision: badDecision }, null, 2));
    log.info(`sample record for the verifier UI: ${log.file}.sample-record.json`);
  }

  const bps = outcomes.map((o) => o.momentumBps).filter((x): x is number => x !== null);
  if (bps.length) log.info(`momentumBps observed: min ${Math.min(...bps)}, max ${Math.max(...bps)} (entry/exit thresholds in the spec: ${seller.ctx.spec.params.entryBps}/${seller.ctx.spec.params.exitBps}). If too few trades, lower thresholds or raise DRIVER_TRADE_HBAR, then re-run on a fresh topic (setup:accounts --new-topic).`);
  log.finish();
}

process.on('unhandledRejection', (e) => log.check('unhandled rejection', false, String(e)));
main().catch((e) => {
  log.check('unexpected error', false, String(e));
  log.finish();
});
