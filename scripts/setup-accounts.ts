import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { AccountCreateTransaction, Hbar, PrivateKey, TopicCreateTransaction } from '@hashgraph/sdk';
import { Wallet } from 'ethers';
import { z } from 'zod';
import { parseEnv } from '@sealededge/core';
import { MirrorClient, createClient } from '@sealededge/hedera';
import { approveRouter, associateToken, choosePool, fetchHbarPools, readSpecFile, VenueEnv } from '@sealededge/agents';
import { defaultMomentumSpec, defaultMeanReversionSpec, parseSpec } from '@sealededge/strategies';
import { upsertEnv } from './lib/envfile';
import { RunLog, loadDotEnv } from './lib/runlog';

loadDotEnv();
const log = new RunLog('setup-accounts');
const newTopic = process.argv.includes('--new-topic');

const Env = VenueEnv.extend({
  SAUCERSWAP_ROUTER_ID: z.preprocess((value) => (value === '' ? undefined : value), VenueEnv.shape.SAUCERSWAP_ROUTER_ID.optional()),
  OPERATOR_ID: z.string().regex(/^\d+\.\d+\.\d+$/),
  OPERATOR_KEY: z.string().min(32),
  SELLER_FUND_HBAR: z.coerce.number().default(40),
  BUYER_FUND_HBAR: z.coerce.number().default(20),
  DRIVER_FUND_HBAR: z.coerce.number().default(60),
  SPEC_PATH: z.string().default('config/specs/momentum.json'),
});

async function main() {
  const env = await log.step('env validated', async () => parseEnv(Env));
  if (!env) return log.finish();
  const operator = createClient({ accountId: env.OPERATOR_ID, privateKey: env.OPERATOR_KEY });
  const mirror = new MirrorClient(env.MIRROR_URL);

  await log.step('operator account reachable and funded', async () => {
    const need = env.SELLER_FUND_HBAR + env.BUYER_FUND_HBAR + env.DRIVER_FUND_HBAR + 5;
    const bal = (await mirror.account(env.OPERATOR_ID)).balance.balance / 1e8;
    if (bal < need) throw new Error(`operator has ${bal.toFixed(1)} HBAR, needs about ${need}`);
    return `${bal.toFixed(1)} HBAR`;
  });

  const accounts = [
    { role: 'SELLER_MOMENTUM', fund: env.SELLER_FUND_HBAR },
    { role: 'SELLER_MEANREV', fund: env.SELLER_FUND_HBAR },
    { role: 'BUYER', fund: env.BUYER_FUND_HBAR },
    { role: 'DRIVER', fund: env.DRIVER_FUND_HBAR },
  ];
  for (const a of accounts) {
    await log.step(`account ${a.role}`, async () => {
      if (process.env[`${a.role}_ID`] && process.env[`${a.role}_KEY`]) return `exists ${process.env[`${a.role}_ID`]}`;
      const key = PrivateKey.generateECDSA();
      const res = await new AccountCreateTransaction().setKey(key.publicKey).setInitialBalance(new Hbar(a.fund)).execute(operator);
      const id = (await res.getReceipt(operator)).accountId!.toString();
      upsertEnv(`${a.role}_KEY`, key.toStringRaw());
      upsertEnv(`${a.role}_ID`, id);
      return `created ${id} with ${a.fund} HBAR (key saved to .env, not printed)`;
    });
  }

  await log.step('ENS manager wallet (Sepolia)', async () => {
    if (process.env.ENS_MANAGER_KEY) return `exists ${new Wallet(process.env.ENS_MANAGER_KEY).address}`;
    const w = Wallet.createRandom();
    upsertEnv('ENS_MANAGER_KEY', w.privateKey);
    return `created ${w.address}. Fund it with Sepolia ETH and make it the owner of ENS_ROOT_NAME`;
  });

  const pool = await log.step('SaucerSwap pool selected', async () => {
    const pools = await fetchHbarPools({ apiUrl: env.SAUCERSWAP_API_URL, apiKey: env.SAUCERSWAP_API_KEY });
    const r = choosePool(pools, { apiUrl: env.SAUCERSWAP_API_URL, minLiquidityHbar: env.MIN_LIQUIDITY_HBAR, poolContractId: env.SAUCERSWAP_POOL_CONTRACT_ID });
    log.info(r.note);
    return r.pool;
  });

  await log.step('momentum strategy spec', async () => {
    if (existsSync(env.SPEC_PATH)) { const spec = parseSpec(readSpecFile(env.SPEC_PATH)); return `kept existing ${env.SPEC_PATH} (pool ${spec.pair.poolContractId})`; }
    if (!pool) throw new Error('no pool selected');
    mkdirSync('config/specs', { recursive: true });
    const { poolContractId, whbarTokenId, assetTokenId, assetSymbol, assetDecimals } = pool;
    writeFileSync(env.SPEC_PATH, `${JSON.stringify(defaultMomentumSpec({ poolContractId, whbarTokenId, assetTokenId, assetSymbol, assetDecimals }), null, 2)}\n`);
    return `wrote ${env.SPEC_PATH}`;
  });
  await log.step('mean-reversion strategy spec', async () => {
    const path = 'config/specs/meanrev.json';
    if (existsSync(path)) return `kept existing ${path}`;
    const momentum = parseSpec(readSpecFile(env.SPEC_PATH));
    mkdirSync('config/specs', { recursive: true });
    writeFileSync(path, `${JSON.stringify(defaultMeanReversionSpec(momentum.pair), null, 2)}\n`);
    return `wrote ${path} using the selected momentum pair`;
  });

  for (const [role, memo, storeSubdir] of [
    ['SELLER_MOMENTUM', 'momentum', 'seller-momentum'],
    ['SELLER_MEANREV', 'meanrev', 'seller-meanrev'],
    ['BUYER', 'buyer', 'buyer'],
  ] as const) {
    await log.step(`HCS topic for ${memo}`, async () => {
      const topicKey = `${role}_TOPIC_ID`;
      if (process.env[topicKey] && !newTopic) return `exists ${process.env[topicKey]}`;
      const key = PrivateKey.fromStringECDSA(process.env[`${role}_KEY`]!);
      const res = await new TopicCreateTransaction().setTopicMemo(`sealededge:${memo}`).setSubmitKey(key.publicKey).execute(operator);
      const id = (await res.getReceipt(operator)).topicId!.toString();
      upsertEnv(topicKey, id);
      const dataDir = process.env.DATA_DIR || 'data';
      const stateFile = `${dataDir}/${storeSubdir}/state.json`;
      if (newTopic && existsSync(stateFile)) {
        renameSync(stateFile, `${stateFile}.bak-${Date.now()}`);
      }
      return `created ${id}; only the ${memo} key can submit`;
    });
  }
  if (!env.SAUCERSWAP_ROUTER_ID) {
    log.check('SAUCERSWAP_ROUTER_ID set', false, 'copy the V1 testnet router contract id from the SaucerSwap docs (Contract Deployments), put it in .env, rerun');
    return log.finish();
  }
  const spec = parseSpec(readSpecFile(env.SPEC_PATH));
  for (const role of ['SELLER_MOMENTUM', 'SELLER_MEANREV', 'BUYER', 'DRIVER']) {
    const id = process.env[`${role}_ID`]!;
    const client = createClient({ accountId: id, privateKey: process.env[`${role}_KEY`]! });
    await log.step(`${role}: associate ${spec.pair.assetSymbol}`, async () => ((await associateToken(client, id, spec.pair.assetTokenId)) ? 'associated' : 'already associated'));
    {
      await log.step(`${role}: approve router to spend ${spec.pair.assetSymbol}`, async () => {
        await approveRouter(client, id, spec.pair.assetTokenId, env.SAUCERSWAP_ROUTER_ID!);
        return 'approved';
      });
    }
  }
  log.finish();
}

main().catch((e) => {
  log.check('unexpected error', false, String(e));
  log.finish();
});
