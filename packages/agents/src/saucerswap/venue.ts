import {
  ContractExecuteTransaction,
  ContractId,
  Hbar,
  ReceiptStatusError,
  type Client,
} from '@hashgraph/sdk';
import { ExternalCallError, type Logger, type StrategySpec } from '@sealededge/core';
import { buildTxFacts, type MirrorClient } from '@sealededge/hedera';
import type { PoolSample, Position, SwapRequest, SwapResult, Venue } from '../venue';
import { evmAccount, evmContract, evmToken, pairIface, routerIface } from './abi';
import { impactBps, minOut, priceHbarPerAsset, quoteOut } from './math';

export interface SaucerSwapConfig {
  client: Client;
  accountId: string;
  mirror: MirrorClient;
  routerContractId: string;
  pair: StrategySpec['pair'];
  slippageBps: number;
  maxImpactBps: number;
  minLiquidityHbar: number;
  gasLimit: number;
  log: Logger;
}

const HBAR_FEE_BUFFER = 100_000_000n; 

export class SaucerSwapVenue implements Venue {
  private constructor(
    private readonly cfg: SaucerSwapConfig,
    private readonly whbarIsToken0: boolean,
  ) {}


  static async create(cfg: SaucerSwapConfig): Promise<SaucerSwapVenue> {
    const { mirror, pair, routerContractId } = cfg;
    const poolEvm = evmContract(pair.poolContractId);
    const token0Raw = await mirror.contractCall(poolEvm, pairIface.encodeFunctionData('token0'));
    const token0 = String(pairIface.decodeFunctionResult('token0', token0Raw)[0]).toLowerCase();
    const whbar = evmToken(pair.whbarTokenId).toLowerCase();
    const asset = evmToken(pair.assetTokenId).toLowerCase();
    if (token0 !== whbar && token0 !== asset) {
      throw new ExternalCallError('saucerswap.verifyPool', 'MISMATCH', `pool ${pair.poolContractId} token0 ${token0} is neither WHBAR nor ${pair.assetSymbol}`);
    }
    if (!(await mirror.contractExists(routerContractId))) {
      throw new ExternalCallError('saucerswap.verifyRouter', 404, `SAUCERSWAP_ROUTER_ID ${routerContractId} does not exist on testnet; copy it from the SaucerSwap docs "Contract Deployments" page`);
    }
    await verifyRouterMatchesPool(cfg, poolEvm);
    return new SaucerSwapVenue(cfg, token0 === whbar);
  }

  async samplePool(): Promise<PoolSample> {
    const { mirror, pair } = this.cfg;
    const raw = await mirror.contractCall(evmContract(pair.poolContractId), pairIface.encodeFunctionData('getReserves'));
    const [r0, r1] = pairIface.decodeFunctionResult('getReserves', raw) as unknown as [bigint, bigint];
    const reserveHbar = this.whbarIsToken0 ? r0 : r1;
    const reserveAsset = this.whbarIsToken0 ? r1 : r0;
    return { reserveHbar, reserveAsset, price: priceHbarPerAsset(reserveHbar, reserveAsset, pair.assetDecimals), at: Date.now() };
  }

  async position(): Promise<Position> {
    const acct = await this.cfg.mirror.account(this.cfg.accountId);
    const asset = acct.balance.tokens.find((t) => t.token_id === this.cfg.pair.assetTokenId);
    return { hbarTinybar: BigInt(acct.balance.balance), assetUnits: BigInt(asset?.balance ?? 0) };
  }

  async swap(req: SwapRequest): Promise<SwapResult> {
    const { pair, minLiquidityHbar, maxImpactBps, slippageBps, log } = this.cfg;
    const pool = await this.samplePool();
    if (pool.reserveHbar < BigInt(Math.round(minLiquidityHbar * 1e8))) {
      return { status: 'skipped', note: `liquidity ${Number(pool.reserveHbar) / 1e8} HBAR below minimum ${minLiquidityHbar}` };
    }
    const pos = await this.position();
    const [reserveIn, reserveOut] = req.side === 'BUY' ? [pool.reserveHbar, pool.reserveAsset] : [pool.reserveAsset, pool.reserveHbar];
    if (req.side === 'BUY' && pos.hbarTinybar < req.amountIn + HBAR_FEE_BUFFER) return { status: 'skipped', note: 'insufficient HBAR balance' };
    if (req.side === 'SELL' && pos.assetUnits < req.amountIn) return { status: 'skipped', note: 'insufficient token balance' };

    const impact = impactBps(req.amountIn, reserveIn, reserveOut);
    if (impact > maxImpactBps) return { status: 'skipped', note: `price impact ${impact}bps exceeds max ${maxImpactBps}bps` };
    const floor = minOut(quoteOut(req.amountIn, reserveIn, reserveOut), slippageBps);

    const to = evmAccount(this.cfg.accountId);
    const deadline = Math.floor(Date.now() / 1000) + 300;
    const buy = req.side === 'BUY';
    const path = buy ? [evmToken(pair.whbarTokenId), evmToken(pair.assetTokenId)] : [evmToken(pair.assetTokenId), evmToken(pair.whbarTokenId)];
    const data = buy
      ? routerIface.encodeFunctionData('swapExactETHForTokens', [floor, path, to, deadline])
      : routerIface.encodeFunctionData('swapExactTokensForETH', [req.amountIn, floor, path, to, deadline]);

    const tx = new ContractExecuteTransaction()
      .setContractId(ContractId.fromString(this.cfg.routerContractId))
      .setGas(this.cfg.gasLimit)
      .setFunctionParameters(Buffer.from(data.slice(2), 'hex'));
    if (buy) tx.setPayableAmount(Hbar.fromTinybars(req.amountIn.toString()));

    let txId: string | undefined;
    try {
      
      const response = await tx.execute(this.cfg.client);
      txId = response.transactionId.toString();
      await response.getReceipt(this.cfg.client);
    } catch (err) {
      if (err instanceof ReceiptStatusError) txId = err.transactionId.toString();
      const status = String((err as { status?: unknown }).status ?? 'ERROR');
      log.warn('swap failed', { side: req.side, txId, status });
      return { status: 'failed', ...(txId ? { txId } : {}), note: `${status}: ${String((err as Error).message).slice(0, 120)}` };
    }

    const records = await this.cfg.mirror.awaitTransaction(txId);
    const facts = buildTxFacts(txId, records, this.cfg.accountId);
    const tokenDelta = BigInt(facts.tokenDeltas[pair.assetTokenId] ?? '0');
    const hbarDelta = BigInt(facts.hbarDelta);
    const fee = BigInt(facts.chargedFee);
    return buy
      ? { status: 'executed', txId, amountIn: -hbarDelta - fee, amountOut: tokenDelta }
      : { status: 'executed', txId, amountIn: -tokenDelta, amountOut: hbarDelta + fee };
  }
}

async function verifyRouterMatchesPool(cfg: SaucerSwapConfig, poolEvm: string): Promise<void> {
  const { mirror, routerContractId, log } = cfg;
  const poolFactory = pairIface.decodeFunctionResult('factory', await mirror.contractCall(poolEvm, pairIface.encodeFunctionData('factory')))[0];
  let routerFactory: string;
  try {
    const raw = await mirror.contractCall(evmContract(routerContractId), routerIface.encodeFunctionData('factory'));
    routerFactory = routerIface.decodeFunctionResult('factory', raw)[0] as string;
  } catch (err) {
    log.warn('router.factory() not callable; could not cross-check router against pool', { error: String((err as Error).message) });
    return;
  }
  if (String(routerFactory).toLowerCase() !== String(poolFactory).toLowerCase()) {
    throw new ExternalCallError(
      'saucerswap.verifyRouter',
      'MISMATCH',
      `router ${routerContractId} factory ${routerFactory} differs from pool factory ${poolFactory}; SAUCERSWAP_ROUTER_ID is not the router for this pool`,
    );
  }
}
