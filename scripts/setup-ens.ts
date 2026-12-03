import { JsonRpcProvider, Wallet } from 'ethers';
import { z } from 'zod';
import { parseEnv } from '@sealededge/core';
import { DEFAULT_NAME_WRAPPER, DEFAULT_REGISTRY, SEPOLIA_CHAIN_ID, EnsAdmin, EnsReader, encodeSellerRecords, isSealed } from '@sealededge/ens';
import { readSpecFile } from '@sealededge/agents';
import { parseSpec, specHash } from '@sealededge/strategies';
import { RunLog, loadDotEnv } from './lib/runlog';

loadDotEnv();
const log = new RunLog('setup-ens');
const seal = process.argv.includes('--seal');
const lockParent = process.argv.includes('--lock-parent');

const Env = z.object({
  SEPOLIA_RPC_URL: z.string().url(),
  ENS_ROOT_NAME: z.string().min(3),
  ENS_MANAGER_KEY: z.string().min(32),
  SELLER_MOMENTUM_ID: z.string(),
  SELLER_MOMENTUM_TOPIC_ID: z.string(),
  SELLER_ENDPOINT: z.string().url().default('http://localhost:8787'),
  PRICE_PER_DECISION_HBAR: z.string().regex(/^\d+(\.\d+)?$/).default('0.05'),
  SPEC_PATH: z.string().default('config/specs/momentum.json'),
});

async function main() {
  const env = await log.step('env validated', async () => parseEnv(Env));
  if (!env) return log.finish();
  const provider = new JsonRpcProvider(env.SEPOLIA_RPC_URL);
  const signer = new Wallet(env.ENS_MANAGER_KEY, provider);
  const admin = new EnsAdmin(signer);
  const spec = parseSpec(readSpecFile(env.SPEC_PATH));
  const label = spec.name;
  const sub = `${label}.${env.ENS_ROOT_NAME}`;

  await log.step('connected to Sepolia', async () => {
    const net = await provider.getNetwork();
    if (net.chainId !== SEPOLIA_CHAIN_ID) throw new Error(`chainId ${net.chainId}, expected ${SEPOLIA_CHAIN_ID}`);
    const bal = await provider.getBalance(signer.address);
    if (bal === 0n) throw new Error(`wallet ${signer.address} has no Sepolia ETH`);
    return `${signer.address}`;
  });
  await log.step('ENS contracts present', async () => {
    for (const a of [DEFAULT_REGISTRY, DEFAULT_NAME_WRAPPER]) if ((await provider.getCode(a)) === '0x') throw new Error(`no contract code at ${a}`);
    return 'registry + NameWrapper';
  });
  const root = await log.step(`${env.ENS_ROOT_NAME} wrapped and owned by manager wallet`, async () => admin.checkRoot(env.ENS_ROOT_NAME));
  if (!root) return log.finish();

  await log.step(`subname ${sub}`, async () => ((await admin.ensureSubname(env.ENS_ROOT_NAME, label, root.resolver)) ? 'created' : 'already exists'));

  const existing = await admin.data(sub);
  const alreadySealed = existing.owner.toLowerCase().endsWith('dead');
  if (!alreadySealed) {
    await log.step('records written', async () => {
      const records = encodeSellerRecords({
        capabilities: { strategy: spec.type, pair: `HBAR/${spec.pair.assetSymbol}`, intervalSec: spec.intervalSec, delivery: 'paid-decision' },
        endpoint: env.SELLER_ENDPOINT,
        agent: `hedera:testnet:${env.SELLER_MOMENTUM_ID}`,
        band: spec.band,
        price: { asset: 'HBAR', amount: env.PRICE_PER_DECISION_HBAR },
        topicId: env.SELLER_MOMENTUM_TOPIC_ID,
        seal: specHash(spec),
      });
      const changed = await admin.writeRecords(sub, root.resolver, records);
      return changed.length ? `wrote ${changed.length} record(s)` : 'already up to date';
    });
  }

  await log.step('records read back and valid', async () => {
    const view = await new EnsReader(provider, { fromBlock: 0 }).readSeller(sub);
    if (!view.parsed) throw new Error(view.parseError ?? 'records invalid');
    if (view.parsed.seal !== specHash(spec)) throw new Error('seal record differs from the local spec hash');
    return `seal ${view.parsed.seal.slice(0, 12)}… topic ${view.parsed.topicId}`;
  });

  if (!seal) {
    log.info(`Not sealed yet. Check the records (especially sealededge.endpoint), then run: pnpm setup:ens --seal [--lock-parent]`);
    log.info(`--lock-parent burns CANNOT_UNWRAP on ${env.ENS_ROOT_NAME}. This is IRREVERSIBLE and is required for the seal to be binding.`);
    return log.finish();
  }

  if (lockParent) await log.step(`lock parent ${env.ENS_ROOT_NAME} (CANNOT_UNWRAP)`, async () => ((await admin.lockParent(env.ENS_ROOT_NAME)) ? 'burned' : 'already burned'));
  await log.step(`seal ${sub} (owner -> dead address, burn fuses)`, async () => {
    await admin.sealSubname(env.ENS_ROOT_NAME, label);
    return 'done';
  });
  const check = await admin.verifySealed(sub, root.resolver);
  for (const [k, v] of Object.entries(check)) log.check(`sealed: ${k}`, Boolean(v));
  if (!isSealed(check)) {
    log.info('ENS did not freeze the name as expected. FALLBACK: the specHash is also in every HCS commit, which cannot be edited. Paste this log back.');
  }
  log.finish();
}

main().catch((e) => {
  log.check('unexpected error', false, String(e));
  log.finish();
});
