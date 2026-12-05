import { JsonRpcProvider, Wallet, getAddress } from 'ethers';
import { z } from 'zod';
import { parseEnv, withPolicy } from '@sealededge/core';
import { DEAD_ADDRESS, ENS_SEPOLIA_CHAIN, EnsAdmin, EnsReader, SEPOLIA_CHAIN_ID, encodeSellerRecords, MANDATE_KEYS, DEFAULT_MANDATE, encodeMandate, parseMandate, isSealed } from '@sealededge/ens';
import { readSpecFile } from '@sealededge/agents';
import { parseSpec, specHash } from '@sealededge/strategies';
import { RunLog, loadDotEnv } from './lib/runlog';

loadDotEnv();
const log = new RunLog('setup-ens');
const seal = process.argv.includes('--seal');
const yes = process.argv.includes('--yes');
const allowLocalhost = process.argv.includes('--allow-localhost');
const optionalString = z.preprocess((v) => v === '' ? undefined : v, z.string().optional());
const optionalId = z.preprocess((v) => v === '' ? undefined : v, z.string().regex(/^\d+\.\d+\.\d+$/).optional());
const Env = z.object({
  SEPOLIA_RPC_URL: z.string().url(), ENS_ROOT_NAME: z.string().min(3), ENS_MANAGER_KEY: z.string().min(32),
  SELLER_MOMENTUM_ID: optionalId, SELLER_MOMENTUM_TOPIC_ID: optionalId,
  SELLER_MEANREV_ID: optionalId, SELLER_MEANREV_TOPIC_ID: optionalId,
  SELLER_ENDPOINT: optionalString, SELLER_MOMENTUM_ENDPOINT: optionalString, SELLER_MEANREV_ENDPOINT: optionalString,
  PRICE_PER_DECISION_HBAR: z.string().regex(/^\d+(\.\d+)?$/).default('0.05'),
  SPEC_PATH: z.string().default('config/specs/momentum.json'), ENS_FROM_BLOCK: z.coerce.number().int().nonnegative().default(0),
  BUYER_MANDATE_NAME: optionalString,
});

async function main() {
  const env = await log.step('environment validated', async () => parseEnv(Env));
  if (!env) return log.finish();
  if (seal && !yes) {
    log.check('irreversible seal authorization', false, 'sealing revokes registry and resolver roles and transfers ownership to the dead address; rerun with --seal --yes after reviewing the baseline');
    return log.finish();
  }

  const provider = new JsonRpcProvider(env.SEPOLIA_RPC_URL);
  const signer = new Wallet(env.ENS_MANAGER_KEY, provider);
  const spec = parseSpec(readSpecFile(env.SPEC_PATH));
  const label = spec.name;
  const sub = `${label}.${env.ENS_ROOT_NAME}`;
  const strategyRole = label.toLowerCase() === 'meanrev' ? 'MEANREV' : 'MOMENTUM';
  const seller = strategyRole === 'MEANREV'
    ? { accountId: env.SELLER_MEANREV_ID, topicId: env.SELLER_MEANREV_TOPIC_ID, endpoint: env.SELLER_MEANREV_ENDPOINT ?? env.SELLER_ENDPOINT ?? 'http://localhost:8802' }
    : { accountId: env.SELLER_MOMENTUM_ID, topicId: env.SELLER_MOMENTUM_TOPIC_ID, endpoint: env.SELLER_MOMENTUM_ENDPOINT ?? env.SELLER_ENDPOINT ?? 'http://localhost:8801' };
  if (!seller.accountId || !seller.topicId) {
    log.check('seller account and topic configured', false, `missing SELLER_${strategyRole}_ID or SELLER_${strategyRole}_TOPIC_ID`);
    return log.finish();
  }
  const endpointHost = new URL(seller.endpoint).hostname.toLowerCase();
  const localhostEndpoint = ['localhost', '127.0.0.1', '::1'].includes(endpointHost);
  if (!log.check('seller endpoint is deployable before sealing', !localhostEndpoint || allowLocalhost,
    localhostEndpoint ? (allowLocalhost ? 'localhost explicitly allowed for local development' : 'endpoint is localhost; use a deployed URL or explicitly pass --allow-localhost') : seller.endpoint)) return log.finish();

  const admin = new EnsAdmin(signer, {}, BigInt(env.ENS_FROM_BLOCK));
  const reader = new EnsReader(provider, { fromBlock: env.ENS_FROM_BLOCK });
  const mandateName = env.BUYER_MANDATE_NAME ?? `buyer.${env.ENS_ROOT_NAME}`;
  const connected = await log.step('connected to Sepolia', async () => {
    const network = await withPolicy('ens.setup.network', () => provider.getNetwork());
    if (network.chainId !== SEPOLIA_CHAIN_ID) throw new Error(`chainId ${network.chainId}, expected Sepolia ${SEPOLIA_CHAIN_ID}`);
    const balance = await withPolicy('ens.setup.balance', () => provider.getBalance(signer.address));
    if (balance === 0n) throw new Error(`manager wallet ${signer.address} has no Sepolia ETH`);
    return signer.address;
  });
  if (!connected) return log.finish();

  const contracts = [ENS_SEPOLIA_CHAIN.contracts.ensRegistry.address, ENS_SEPOLIA_CHAIN.contracts.ensUniversalResolver.address,
    ENS_SEPOLIA_CHAIN.contracts.ensUniversalHelper.address, ENS_SEPOLIA_CHAIN.contracts.ensUserRegistryFactory.address,
    ENS_SEPOLIA_CHAIN.contracts.ensUserRegistryImpl.address, ENS_SEPOLIA_CHAIN.contracts.ensVerifiableFactory.address,
    ENS_SEPOLIA_CHAIN.contracts.ensPermissionedResolverImpl.address];
  const contractsReady = await log.step('official ENSv2 Sepolia deployments present', async () => {
    for (const address of contracts) if (await withPolicy(`ens.setup.code(${address})`, () => provider.getCode(address)) === '0x') throw new Error(`no code at ENSv2 deployment ${address}`);
    return `${contracts.length} deployment addresses have contract code`;
  });
  if (!contractsReady) return log.finish();

  const root = await log.step(`${env.ENS_ROOT_NAME} ENSv2 registry and manager ownership`, async () => {
    const info = await admin.checkRoot(env.ENS_ROOT_NAME);
    return { ...info, summary: `owner ${info.data.owner}; registry ${info.registryAddress}; child registry ${info.subregistryAddress}` };
  });
  if (!root) return log.finish();

  const ensured = await log.step(`ENSv2 seller subname ${sub} registered`, async () => {
    const created = await admin.ensureSubname(env.ENS_ROOT_NAME, label, root.resolver);
    return created ? 'registered with register() and dedicated Permissioned Resolver' : 'already registered';
  });
  if (ensured === undefined) return log.finish();

  const mandateLabel = mandateName.split('.')[0]!;
  const mandateEnsured = await log.step(`ENSv2 buyer mandate name ${mandateName} registered`, async () => {
    if (!mandateName.endsWith(`.${env.ENS_ROOT_NAME}`)) throw new Error('BUYER_MANDATE_NAME must be a direct child of ENS_ROOT_NAME');
    const created = await admin.ensureSubname(env.ENS_ROOT_NAME, mandateLabel, root.resolver);
    return created ? 'registered with a dedicated Permissioned Resolver' : 'already registered';
  });
  if (mandateEnsured === undefined) return log.finish();
  const mandateState = await log.step(`buyer mandate records on ${mandateName}`, async () => {
    const raw = await reader.readTexts(mandateName, Object.values(MANDATE_KEYS));
    const parsed = parseMandate(raw);
    if (parsed.ok) return 'existing ENSv2 mandate is valid and preserved';
    if (Object.values(MANDATE_KEYS).some((key) => (raw[key] ?? '') !== '')) throw new Error(`existing mandate records are malformed: ${parsed.error}`);
    const resolver = await admin.resolver(mandateName);
    await admin.writeRecords(mandateName, resolver, encodeMandate(DEFAULT_MANDATE));
    return 'initialized conservative default mandate (10 HBAR, 15% drawdown, unpaused)';
  });
  if (!mandateState) return log.finish();

  const current = await log.step(`read ${sub} chain owner`, async () => admin.data(sub));
  if (!current) return log.finish();
  const alreadySealed = getAddress(current.owner) === getAddress(DEAD_ADDRESS);
  const recordsToWrite = encodeSellerRecords({
    capabilities: { strategy: spec.type, pair: `HBAR/${spec.pair.assetSymbol}`, intervalSec: spec.intervalSec, delivery: 'paid-decision', capitalHbar: spec.sizing.capitalHbar, assetTokenId: spec.pair.assetTokenId },
    endpoint: seller.endpoint, agent: `hedera:testnet:${seller.accountId}`, band: spec.band,
    price: { asset: 'HBAR', amount: env.PRICE_PER_DECISION_HBAR }, topicId: seller.topicId, seal: specHash(spec),
  });
  if (!alreadySealed) {
    const wrote = await log.step('sealededge records written through the active Permissioned Resolver', async () => {
      const changed = await admin.writeRecords(sub, root.resolver, recordsToWrite);
      return changed.length ? `updated ${changed.length} record(s)` : 'records already match';
    });
    if (wrote === undefined) return log.finish();
  } else log.check('seller already sealed', true, 'records are read-only; no write attempted');

  const recordsValid = await log.step('read ENSv2 seller records live and validate', async () => {
    const view = await reader.readSeller(sub);
    if (!view.parsed) throw new Error(view.parseError ?? 'records invalid');
    if (view.parsed.seal !== specHash(spec) || view.parsed.topicId !== seller.topicId || view.parsed.endpoint !== seller.endpoint) throw new Error('live seal, topic, or endpoint differs from configured values');
    return `seal ${view.parsed.seal.slice(0, 12)}… topic ${view.parsed.topicId}; endpoint ${view.parsed.endpoint}`;
  });
  if (!recordsValid) return log.finish();

  if (!seal) {
    log.info(`Records are live on ENSv2. Review them, then run: pnpm setup:ens --seal --yes`);
    log.info('No sealing action has run. Registry role revocation and dead-address transfer are irreversible.');
    return log.finish();
  }
  if (!alreadySealed) {
    const baseline = await log.step(`baseline seal probes for ${sub}`, () => admin.verifySealed(sub, root.resolver));
    if (!baseline) return log.finish();
    log.check('baseline owner is not dead', !baseline.ownerIsDead, String(baseline.ownerIsDead));
    log.check('baseline setText probe is reliable', !baseline.writeBlocked, baseline.writeBlocked ? 'setText simulation already reverts' : 'setText simulation succeeds for the manager');
    if (baseline.ownerIsDead || baseline.writeBlocked) { log.check('baseline probe reliable', false, 'baseline probe unreliable'); return log.finish(); }
    log.info('Sealing revokes manager roles registry-wide on the sealededge.eth subregistry, affecting all subnames.');
    const sealed = await log.step(`ENSv2 role seal and dead-address transfer for ${sub}`, async () => {
      await admin.sealSubname(env.ENS_ROOT_NAME, label);
      return 'revoked registry/resolver roles and transferred owner to the dead address';
    });
    if (!sealed) return log.finish();
  }
  const check = await log.step(`verify ${sub} sealed from chain state`, () => admin.verifySealed(sub, root.resolver));
  if (!check) return log.finish();
  for (const [key, ok] of Object.entries(check)) log.check(`sealed: ${key}`, Boolean(ok));
  if (!isSealed(check)) { log.info('Seal verification failed; chain state does not prove every ENSv2 restriction.'); return log.finish(); }
  const afterSeal = await log.step('re-read seller records after sealing', async () => {
    const view = await reader.readSeller(sub);
    if (!view.parsed) throw new Error(view.parseError ?? 'sealed records are unreadable');
    if (view.parsed.seal !== specHash(spec) || view.parsed.topicId !== seller.topicId || view.parsed.endpoint !== seller.endpoint) throw new Error('seal, topic, or endpoint changed after sealing');
    return `readable and unchanged: seal ${view.parsed.seal.slice(0, 12)}… topic ${view.parsed.topicId}; endpoint ${view.parsed.endpoint}`;
  });
  if (!afterSeal) return log.finish();
  log.finish();
}

main().catch((err) => { log.check('unexpected error', false, String(err)); log.finish(); });
