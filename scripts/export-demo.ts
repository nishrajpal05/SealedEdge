import { mkdirSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { CommitMessage, Decision, SellerReport, Snapshot, checkRevealedRecord, fetchJson, hashOf } from '@sealededge/core';
import { RunLog } from './lib/runlog';

const log = new RunLog('demo-export');
const [apiArg, sellerArg] = process.argv.slice(2);
const base = apiArg?.replace(/\/$/, '');
const sellerName = sellerArg?.toLowerCase();
const Reveal = z.object({
  spec: z.unknown(),
  records: z.array(z.object({ seq: z.number().int().positive(), snapshot: Snapshot, decision: Decision })),
});

async function main(): Promise<void> {
  const argsOk = log.check('arguments', Boolean(base && sellerName), 'usage: pnpm demo:export <public-api-url> <seller.ens-name>');
  if (!argsOk) return log.finish();
  const report = await log.step('read verified report', async () => {
    const value = await fetchJson(`${base}/api/sellers/${encodeURIComponent(sellerName!)}/report`, SellerReport, { call: 'demo.report', timeoutMs: 15_000, retries: 1 });
    if (!value || value.summary.cycles === 0) throw new Error('seller has no committed cycles');
    return value;
  });
  if (!report) return log.finish();
  log.info(`report contains ${report.summary.verified} verified of ${report.summary.cycles} cycles`);

  const endpoint = report.seller.records['sealededge.endpoint'];
  if (!endpoint) {
    log.check('seller endpoint available', false, 'sealededge.endpoint is absent from the live ENS records');
    return log.finish();
  }
  const reveal = await log.step('read seller reveal', async () => {
    const value = await fetchJson(`${endpoint.replace(/\/$/, '')}/reveal`, Reveal, { call: 'demo.reveal', timeoutMs: 15_000, retries: 1 });
    if (!value) throw new Error('seller has not enabled reveal');
    return value;
  });
  if (!reveal) return log.finish();
  log.info(`${reveal.records.length} revealed records`);

  const record = [...reveal.records].sort((a, b) => b.seq - a.seq).find((r) => {
    const cycle = report!.cycles.find((c) => c.seq === r.seq);
    return cycle?.commitHashes !== null && cycle?.commitHashes !== undefined;
  });
  const cycle = record && report.cycles.find((c) => c.seq === record.seq);
  if (!record || !cycle?.commitHashes) {
    log.check('matching committed reveal', false, 'no revealed record has a corresponding commit in the public report');
    return log.finish();
  }
  const commit = CommitMessage.parse({
    v: 1, t: 'commit', sellerId: report.seller.name, seq: record.seq,
    snapshotHash: cycle.commitHashes.snapshotHash, decisionHash: cycle.commitHashes.decisionHash,
    specHash: cycle.commitHashes.specHash, ts: 0,
  });
  const original = checkRevealedRecord(commit, { snapshotHash: hashOf(record.snapshot), decisionHash: hashOf(record.decision) });
  const tamperedDecision = { ...record.decision, reason: `${record.decision.reason} (tampered)` };
  const tampered = checkRevealedRecord(commit, { snapshotHash: hashOf(record.snapshot), decisionHash: hashOf(tamperedDecision) });
  if (!original.snapshotOk || !original.decisionOk || tampered.decisionOk) {
    log.check('tamper proof', false, `original snapshot=${original.snapshotOk}, original decision=${original.decisionOk}, tampered decision=${tampered.decisionOk}`);
    return log.finish();
  }

  const slug = sellerName!.replace(/[^a-z0-9.-]/g, '-');
  const payload = { kind: 'recorded-public-data', exportedAt: new Date().toISOString(), report, proof: { commit, record, tamperedDecision, original, tampered } };
  mkdirSync('apps/web/public/demo', { recursive: true });
  writeFileSync(`apps/web/public/demo/${slug}.json`, `${JSON.stringify(payload, null, 2)}\n`);
  const index = { sellers: [{ name: report.seller.name, file: `/demo/${slug}.json`, exportedAt: payload.exportedAt }] };
  writeFileSync('apps/web/public/demo/index.json', `${JSON.stringify(index, null, 2)}\n`);
  log.check('original reveal hashes verify', true, `seq ${record.seq}`);
  log.check('tampered reveal is rejected', true, 'decision hash does not match the HCS commitment');
  log.check('recorded demo exported', true, `apps/web/public/demo/${slug}.json`);
  log.finish();
}

main().catch((error: unknown) => {
  log.check('unexpected error', false, String(error));
  log.finish();
});
