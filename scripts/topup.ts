import { Hbar, TransferTransaction } from '@hashgraph/sdk';
import { z } from 'zod';
import { parseEnv } from '@sealededge/core';
import { MirrorClient, createClient } from '@sealededge/hedera';
import { RunLog, loadDotEnv } from './lib/runlog';


loadDotEnv();
const log = new RunLog('topup');
const [role = 'DRIVER', amountArg = '40'] = process.argv.slice(2);

const Env = z.object({
  OPERATOR_ID: z.string().regex(/^\d+\.\d+\.\d+$/),
  OPERATOR_KEY: z.string().min(32),
  MIRROR_URL: z.preprocess((v) => v === '' ? undefined : v, z.string().url().default('https://testnet.mirrornode.hedera.com')),
});

async function main() {
  const env = await log.step('env validated', async () => parseEnv(Env));
  if (!env) return log.finish();
  const amount = Number(amountArg);
  const toId = process.env[`${role}_ID`];
  await log.step('arguments', async () => {
    if (!toId) throw new Error(`no ${role}_ID in .env (roles: DRIVER, SELLER_MOMENTUM, BUYER)`);
    if (!(amount > 0 && amount <= 500)) throw new Error('amount must be between 0 and 500 HBAR');
    return `${role} ${toId} +${amount} HBAR`;
  });
  if (!toId) return log.finish();
  const mirror = new MirrorClient(env.MIRROR_URL);
  const operator = createClient({ accountId: env.OPERATOR_ID, privateKey: env.OPERATOR_KEY });
  const before = (await mirror.account(toId)).balance.balance / 1e8;
  await log.step(`transfer to ${role}`, async () => {
    const res = await new TransferTransaction().addHbarTransfer(env.OPERATOR_ID, new Hbar(-amount)).addHbarTransfer(toId, new Hbar(amount)).execute(operator);
    await res.getReceipt(operator);
    return `sent ${amount} HBAR (was ${before.toFixed(2)} HBAR)`;
  });
  log.finish();
}

main().catch((e) => {
  log.check('unexpected error', false, String(e));
  log.finish();
});
