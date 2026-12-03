import { JsonRpcProvider } from 'ethers';
import { z } from 'zod';
import { decodeMessages, MirrorClient } from '@sealededge/hedera';
import { fetchHbarPools } from '@sealededge/agents';
import { tsToMs } from '@sealededge/core';
import type { RunLog } from './runlog';


export async function runHealth(log: RunLog, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const mirror = new MirrorClient(env.MIRROR_URL ?? 'https://testnet.mirrornode.hedera.com');
  await log.step('Hedera mirror node reachable', async () => {
    await mirror.account(env.OPERATOR_ID ?? '0.0.2');
    return 'ok';
  });
  if (env.SEPOLIA_RPC_URL) {
    await log.step('Sepolia RPC reachable', async () => `block ${await new JsonRpcProvider(env.SEPOLIA_RPC_URL).getBlockNumber()}`);
  } else log.check('SEPOLIA_RPC_URL set', false, 'needed for ENS');
  await log.step('SaucerSwap API reachable', async () => {
    const pools = await fetchHbarPools({ apiUrl: env.SAUCERSWAP_API_URL ?? 'https://test-api.saucerswap.finance', apiKey: env.SAUCERSWAP_API_KEY });
    return `${pools.length} HBAR pools`;
  });
  if (env.SELLER_MOMENTUM_TOPIC_ID) {
    await log.step('seller is committing (latest commit < 5 min old)', async () => {
      const all = decodeMessages(await mirror.topicMessages(env.SELLER_MOMENTUM_TOPIC_ID!)).messages.filter((m) => m.msg.t === 'commit');
      const last = all[all.length - 1];
      if (!last) throw new Error('no commits on the topic yet');
      const ageSec = Math.round((Date.now() - tsToMs(last.consensusTimestamp)) / 1000);
      if (ageSec > 300) throw new Error(`latest commit is ${ageSec}s old; is the seller running?`);
      return `${all.length} commits, latest ${ageSec}s ago`;
    });
  }
}

const Sellers = z.array(z.object({ name: z.string() }));

export async function checkDeployment(log: RunLog, apiUrl: string, webUrl?: string, webOrigin?: string): Promise<void> {
  await log.step(`API health ${apiUrl}/health`, async () => {
    const r = await fetch(`${apiUrl}/health`);
    if (!r.ok) throw new Error(`status ${r.status}`);
    return `status ${r.status}`;
  });
  await log.step('API security headers', async () => {
    const r = await fetch(`${apiUrl}/health`);
    if (r.headers.get('x-content-type-options') !== 'nosniff') throw new Error('x-content-type-options missing');
    return 'nosniff present';
  });
  await log.step('API is read-only (POST rejected)', async () => {
    const r = await fetch(`${apiUrl}/api/sellers`, { method: 'POST' });
    if (r.status !== 405) throw new Error(`expected 405, got ${r.status}`);
    return '405';
  });
  const sellers = await log.step('API lists sellers', async () => {
    const r = await fetch(`${apiUrl}/api/sellers`);
    if (!r.ok) throw new Error(`status ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const list = Sellers.parse(await r.json());
    if (!list.length) throw new Error('no sellers returned');
    return list;
  });
  if (sellers?.[0]) {
    await log.step(`report for ${sellers[0].name}`, async () => {
      const r = await fetch(`${apiUrl}/api/sellers/${sellers[0]!.name}/report`);
      if (!r.ok) throw new Error(`status ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const j = (await r.json()) as { summary: { cycles: number; failed: number } };
      return `${j.summary.cycles} cycles, ${j.summary.failed} failed`;
    });
  }
  if (webOrigin) {
    await log.step(`CORS allows ${webOrigin}`, async () => {
      const r = await fetch(`${apiUrl}/health`, { headers: { origin: webOrigin } });
      if (r.headers.get('access-control-allow-origin') !== webOrigin) throw new Error(`allow-origin is ${r.headers.get('access-control-allow-origin')}`);
      return 'ok';
    });
  }
  if (webUrl) {
    await log.step(`web ${webUrl}`, async () => {
      const r = await fetch(webUrl);
      if (!r.ok) throw new Error(`status ${r.status}`);
      if (!(await r.text()).includes('SealedEdge')) throw new Error('page does not look like SealedEdge');
      return 'ok';
    });
  }
}
