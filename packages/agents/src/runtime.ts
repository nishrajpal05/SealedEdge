import { JsonRpcProvider } from 'ethers';
import { createLogger, isSafeEndpoint, type Logger } from '@sealededge/core';
import { EnsReader, MandateReader } from '@sealededge/ens';
import { HederaLedger, MirrorClient, collectVerifyInput, createClient, decodeMessages } from '@sealededge/hedera';
import { getStrategy, parseSpec, specHash } from '@sealededge/strategies';
import { existsSync } from 'node:fs';
import type { Client } from '@hashgraph/sdk';
import { readSpecFile, type BuyerEnv, type DriverEnv, type SellerEnv } from './config';
import type { DriverConfig } from './driver';
import { withDrift } from './drift';
import { DecisionPurchaser } from './payments/buyer';
import { SaucerSwapVenue, type SaucerSwapConfig } from './saucerswap/venue';
import { CircuitBreakerVenue } from './venue';
import { createSellerServer } from './server';
import { FileSellerStore } from './store';
import { AnthropicClient } from './buyer/llm';
import { LlmAllocator, RuleAllocator, type Allocator } from './buyer/allocator';
import { BuyerStore } from './buyer/store';
import type { BuyerDeps, SellerRef } from './buyer/buyer';
import type { SellerContext, SellerDeps } from './seller';

const venueConfig = (env: DriverEnv | SellerEnv | BuyerEnv, client: Client, accountId: string, mirror: MirrorClient, pair: SaucerSwapConfig['pair'], log: Logger): SaucerSwapConfig => ({
  client, accountId, mirror, routerContractId: env.SAUCERSWAP_ROUTER_ID, pair,
  slippageBps: env.SLIPPAGE_BPS, maxImpactBps: env.MAX_IMPACT_BPS, minLiquidityHbar: env.MIN_LIQUIDITY_HBAR, gasLimit: env.SWAP_GAS, log,
});

export async function assertAccountHbarBalance(mirror: MirrorClient, accountId: string, minimumHbar: number, topupCommand: string): Promise<number> {
  const balanceHbar = (await mirror.account(accountId)).balance.balance / 1e8;
  if (balanceHbar < minimumHbar) throw new Error(`${accountId} has ${balanceHbar.toFixed(2)} HBAR; need at least ${minimumHbar.toFixed(2)} HBAR. Top up with: ${topupCommand}`);
  return balanceHbar;
}
export interface SellerRuntime {
  ctx: SellerContext;
  deps: SellerDeps;
  client: Client;
  mirror: MirrorClient;
  store: FileSellerStore;
  server: ReturnType<typeof createSellerServer>;
  port: number;
  driftMultiplier: number | null;
}

export async function createSellerRuntime(env: SellerEnv, log: Logger = createLogger('seller')): Promise<SellerRuntime> {
  const spec = parseSpec(readSpecFile(env.SPEC_PATH));
  const client = createClient({ accountId: env.SELLER_ID, privateKey: env.SELLER_KEY });
  const mirror = new MirrorClient(env.MIRROR_URL);
  const rawVenue = await SaucerSwapVenue.create(venueConfig(env, client, env.SELLER_ID, mirror, spec.pair, log));
  const venue = new CircuitBreakerVenue(rawVenue, log);
  const dir = `${env.DATA_DIR}/seller-${spec.name}`;
  const store = new FileSellerStore(dir);
  const sellerId = `${spec.name}.${env.ENS_ROOT_NAME}`;
  const base = getStrategy(spec.type);
  const strategy = env.SELLER_DRIFT_MULTIPLIER ? withDrift(base, env.SELLER_DRIFT_MULTIPLIER) : base;
  if (env.SELLER_DRIFT_MULTIPLIER) log.warn('DRIFT TEST MODE ON: this seller deliberately breaches its declared band', { multiplier: env.SELLER_DRIFT_MULTIPLIER });
  return {
    ctx: { sellerId, topicId: env.SELLER_TOPIC_ID, spec, specHash: specHash(spec) },
    deps: { ledger: new HederaLedger(client, mirror), venue, store, log, now: () => Date.now(), strategy },
    client, mirror, store, port: env.SELLER_PORT, driftMultiplier: env.SELLER_DRIFT_MULTIPLIER ?? null,
    server: createSellerServer({
      sellerId, accountId: env.SELLER_ID, spec, store, mirror,
      priceTinybar: BigInt(Math.round(Number(env.PRICE_PER_DECISION_HBAR) * 1e8)),
      facilitatorUrl: env.X402_FACILITATOR_URL, x402FeePayer: env.X402_FEE_PAYER,
      revealEnabled: () => env.REVEAL || existsSync(`${dir}/REVEAL`),
      usedPaymentsFile: `${dir}/used-payments.json`,
    }),
  };
}

export async function createDriverRuntime(env: DriverEnv, log: Logger = createLogger('driver')): Promise<{ venue: CircuitBreakerVenue; cfg: DriverConfig; client: Client }> {
  const spec = parseSpec(readSpecFile(env.SPEC_PATH));
  const client = createClient({ accountId: env.DRIVER_ID, privateKey: env.DRIVER_KEY });
  const rawVenue = await SaucerSwapVenue.create(venueConfig(env, client, env.DRIVER_ID, new MirrorClient(env.MIRROR_URL), spec.pair, log));
  const venue = new CircuitBreakerVenue(rawVenue, log);
  return { venue, client, cfg: { tradeHbar: env.DRIVER_TRADE_HBAR, waveSec: env.DRIVER_WAVE_SEC, intervalSec: env.DRIVER_INTERVAL_SEC, assetDecimals: spec.pair.assetDecimals } };
}

export interface BuyerRuntime {
  deps: BuyerDeps;
  store: BuyerStore;
  mandateName: string;
  mandate: () => ReturnType<MandateReader['read']>;
  onKillChange: (killed: boolean) => Promise<void>;
}

export async function createBuyerRuntime(env: BuyerEnv, log: Logger = createLogger('buyer')): Promise<BuyerRuntime> {
  const spec = parseSpec(readSpecFile(env.SPEC_PATH)); // the buyer mirrors on this pair
  const client = createClient({ accountId: env.BUYER_ID, privateKey: env.BUYER_KEY });
  const mirror = new MirrorClient(env.MIRROR_URL);
  const ledger = new HederaLedger(client, mirror);
  const venue = await SaucerSwapVenue.create(venueConfig(env, client, env.BUYER_ID, mirror, spec.pair, log));
  const provider = new JsonRpcProvider(env.SEPOLIA_RPC_URL);
  const ens = new EnsReader(provider, { fromBlock: env.ENS_FROM_BLOCK });
  const mandateName = env.BUYER_MANDATE_NAME ?? `buyer.${env.ENS_ROOT_NAME}`;
  const mandate = new MandateReader(provider, mandateName);
  const store = new BuyerStore(`${env.DATA_DIR}/buyer/state.json`);
  const initialState = await store.get();
  if (initialState.decisionSeq === 0) {
    try {
      const { messages } = decodeMessages(await mirror.topicMessages(env.BUYER_TOPIC_ID));
      const decisions = messages.filter((m): m is typeof m & { msg: Extract<typeof m.msg, { t: 'decision' }> } => m.msg.t === 'decision');
      if (decisions.length > 0) {
        const netHbar: Record<string, bigint> = {};
        await store.update((s) => {
          for (const { msg } of decisions) {
            if (msg.seq > s.decisionSeq) s.decisionSeq = msg.seq;
            if (msg.action === 'drop') s.dropped[msg.seller] = msg.reason;
            if (msg.sellerSeq !== undefined) s.lastSeenSeq[msg.seller] = Math.max(s.lastSeenSeq[msg.seller] ?? 0, msg.sellerSeq);
            if (msg.action === 'pause') {
              s.lastPaused = true;
              if (msg.reason.includes('kill switch')) s.killed = true;
            }
            if (msg.action === 'resume') {
              s.lastPaused = false;
              if (msg.reason.includes('kill switch')) s.killed = false;
            }
            if (msg.action === 'buy' && msg.hbarTinybar) netHbar[msg.seller] = (netHbar[msg.seller] ?? 0n) + BigInt(msg.hbarTinybar);
            if (msg.action === 'sell') netHbar[msg.seller] = 0n;
            s.recent = [...s.recent.slice(-49), { seq: msg.seq, seller: msg.seller, action: msg.action, reason: msg.reason, ts: msg.ts }];
          }
        });
        // Reconcile open holdings from on-chain token balance after an ephemeral disk reset.
        const openEntries = Object.entries(netHbar).filter(([, v]) => v > 0n);
        if (openEntries.length > 0 && Object.keys((await store.get()).holdings).length === 0) {
          const pos = await venue.position().catch(() => null);
          if (pos && pos.assetUnits > 0n) {
            const totalOpen = openEntries.reduce((sum, [, v]) => sum + v, 0n);
            await store.update((s) => {
              let assigned = 0n;
              openEntries.forEach(([sellerName, amt], idx) => {
                const share = idx === openEntries.length - 1 ? pos.assetUnits - assigned : (pos.assetUnits * amt) / totalOpen;
                assigned += share;
                if (share > 0n) s.holdings[sellerName] = share.toString();
              });
            });
          }
        }
        log.info('recovered buyer state from HCS topic', { decisions: decisions.length });
      }
    } catch (err) {
      log.warn('could not recover buyer state from HCS topic', { error: String((err as Error).message) });
    }
  }

  let allocator: Allocator = new RuleAllocator();
  if (env.ANTHROPIC_API_KEY) {
    const llm = new AnthropicClient({
      apiKey: env.ANTHROPIC_API_KEY, model: env.LLM_MODEL, maxTokensPerCycle: env.LLM_MAX_TOKENS, spendCapUsd: env.LLM_SPEND_CAP_USD,
      priceInPerMTok: env.LLM_PRICE_IN_PER_MTOK, priceOutPerMTok: env.LLM_PRICE_OUT_PER_MTOK,
    });
    allocator = new LlmAllocator(
      llm,
      { get: () => store.snapshotSpend(), add: (usd) => store.update((s) => void (s.llmSpendUsd += usd)) },
      { spendCapUsd: env.LLM_SPEND_CAP_USD, maxTokensPerCycle: env.LLM_MAX_TOKENS },
      log,
    );
  } else log.warn('ANTHROPIC_API_KEY not set: using rule-based allocation only');

  const sellers = async (): Promise<SellerRef[]> => {
    const names = (await ens.listSubnames(env.ENS_ROOT_NAME)).filter((n) => n !== mandateName);
    const refs: SellerRef[] = [];
    for (const name of names) {
      const v = await ens.readSeller(name).catch(() => null);
      if (!v?.parsed) continue;
      if (!isSafeEndpoint(v.parsed.endpoint, env.ALLOW_LOCAL_ENDPOINTS)) {
        log.warn('ignoring seller with unsafe endpoint URL', { seller: name, endpoint: v.parsed.endpoint });
        continue;
      }
      refs.push({
        name, endpoint: v.parsed.endpoint, topicId: v.parsed.topicId, accountId: v.parsed.agent.split(':')[2]!,
        capitalHbar: v.parsed.capabilities.capitalHbar, band: v.parsed.band, sealHash: v.parsed.seal,
        priceTinybar: BigInt(Math.round(Number(v.parsed.price.amount) * 1e8)),
      });
    }
    return refs;
  };

  const onKillChange = async (killed: boolean) => {
    let seq = 0;
    const ts = Date.now();
    const reason = killed ? 'kill switch activated by owner' : 'kill switch cleared by owner';
    await store.update((s) => {
      seq = ++s.decisionSeq;
      s.lastPaused = killed;
      s.recent = [...s.recent.slice(-49), { seq, seller: '*', action: killed ? 'pause' : 'resume', reason, ts }];
    });
    await ledger.submit(env.BUYER_TOPIC_ID, {
      v: 1, t: 'decision', buyerId: mandateName, seq, seller: '*', action: killed ? 'pause' : 'resume', reason, ts,
    });
  };

  return {
    store, mandateName, mandate: () => mandate.read(), onKillChange,
    deps: {
      buyerId: `${mandateName}`, decisionTopicId: env.BUYER_TOPIC_ID, assetDecimals: spec.pair.assetDecimals, minTradeHbar: env.BUYER_MIN_TRADE_HBAR,
      sellers,
      loadHistory: (s) => collectVerifyInput(mirror, { topicId: s.topicId, accountId: s.accountId, assetTokenId: spec.pair.assetTokenId }),
      mandate: () => mandate.read(),
      purchaser: new DecisionPurchaser({ client, buyerAccountId: env.BUYER_ID, buyerKey: env.BUYER_KEY, log, allowLocalEndpoints: env.ALLOW_LOCAL_ENDPOINTS }),
      venue, ledger, store, allocator, log, now: () => Date.now(),
      edgeGate: {
        enabled: env.BUYER_EDGE_GATE,
        ...(env.BUYER_ESTIMATED_SWAP_GAS_HBAR !== undefined ? { fallbackRoundTripGasHbar: env.BUYER_ESTIMATED_SWAP_GAS_HBAR } : {}),
      },
    },
  };
}
