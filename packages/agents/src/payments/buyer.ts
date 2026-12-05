import { Hbar, TransactionId, TransferTransaction, AccountId, PrivateKey, type Client } from '@hashgraph/sdk';
import { assertSafeEndpoint, ExternalCallError, type Logger } from '@sealededge/core';
import { DeliveredDecision, PaymentRequired, type X402Requirements } from './types';

export interface PurchaseResult {
  decision: DeliveredDecision;
  rail: 'x402' | 'transfer-fallback';
  /** Transfer tx id when the fallback rail was used (the buyer then writes an HCS receipt). */
  payTxId?: string;
  amountTinybar: bigint;
}

interface Raw {
  status: number;
  json: unknown;
}

async function request(url: string, headers: Record<string, string> = {}, timeoutMs = 20_000): Promise<Raw> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: controller.signal });
    return { status: res.status, json: await res.json().catch(() => null) };
  } catch (err) {
    throw new ExternalCallError(`seller.request(${url})`, 'NETWORK', String((err as Error).message), true);
  } finally {
    clearTimeout(timer);
  }
}

export interface PurchaserDeps {
  client: Client;
  buyerAccountId: string;
  buyerKey: string;
  log: Logger;
  allowLocalEndpoints?: boolean;
}

/**
 * x402 is simulated/unverified on Hedera. Transfer fallback is implemented but has not been live-tested.
 * ANY failure on that rail automatically falls back to a plain HBAR transfer whose memo binds it to the decision.
 * Both paths are logged.
 */
export class DecisionPurchaser {
  constructor(private readonly deps: PurchaserDeps) {}

  async buy(endpoint: string, _sellerId: string, seq: number): Promise<PurchaseResult> {
    await assertSafeEndpoint(endpoint, this.deps.allowLocalEndpoints ?? false);
    const url = `${endpoint.replace(/\/$/, '')}/decisions/${seq}`;
    const first = await request(url);
    if (first.status === 200) {
      return { decision: DeliveredDecision.parse(first.json), rail: 'transfer-fallback', amountTinybar: 0n };
    }
    if (first.status !== 402) throw new ExternalCallError(`seller.decisions(${seq})`, first.status, `expected 402 payment required, got ${JSON.stringify(first.json).slice(0, 150)}`);
    const required = PaymentRequired.safeParse(first.json);
    if (!required.success) throw new ExternalCallError(`seller.decisions(${seq})`, 402, `unreadable payment requirements: ${required.error.issues[0]?.message}`);
    const { accepts, fallback } = required.data;
    const amount = BigInt(fallback.amountTinybar);

    const x402 = accepts[0];
    if (x402) {
      try {
        const header = await this.buildX402Header(x402);
        const paid = await request(url, { 'x-payment': header });
        if (paid.status === 200) return { decision: DeliveredDecision.parse(paid.json), rail: 'x402', amountTinybar: BigInt(x402.maxAmountRequired) };
        throw new Error(`seller answered ${paid.status}: ${JSON.stringify(paid.json).slice(0, 150)}`);
      } catch (err) {
        this.deps.log.warn('x402 payment failed, falling back to plain transfer', { seq, error: String((err as Error).message) });
      }
    } else {
      this.deps.log.info('seller advertises no x402 facilitator, using transfer rail', { seq });
    }

    const txId = await this.transfer(fallback.payTo, amount, fallback.memo);
    const paid = await request(url, { 'x-payment-tx': txId });
    if (paid.status !== 200) throw new ExternalCallError(`seller.decisions(${seq})`, paid.status, `paid via transfer ${txId} but seller refused: ${JSON.stringify(paid.json).slice(0, 150)}`);
    return { decision: DeliveredDecision.parse(paid.json), rail: 'transfer-fallback', payTxId: txId, amountTinybar: amount };
  }

  private async transfer(payTo: string, amount: bigint, memo: string): Promise<string> {
    const { client, buyerAccountId } = this.deps;
    const res = await new TransferTransaction()
      .addHbarTransfer(buyerAccountId, Hbar.fromTinybars((-amount).toString()))
      .addHbarTransfer(payTo, Hbar.fromTinybars(amount.toString()))
      .setTransactionMemo(memo)
      .execute(client);
    await res.getReceipt(client);
    return res.transactionId.toString();
  }

  /** Builds the x402 "exact" payload: a partially signed transfer the facilitator co-signs as fee payer. Unverified against a live facilitator. */
  private async buildX402Header(req: X402Requirements): Promise<string> {
    const feePayer = typeof req.extra?.feePayer === 'string' ? req.extra.feePayer : undefined;
    if (!feePayer) throw new Error('requirements carry no extra.feePayer');
    const { client, buyerAccountId, buyerKey } = this.deps;
    const amount = BigInt(req.maxAmountRequired);
    const tx = new TransferTransaction()
      .setTransactionId(TransactionId.generate(AccountId.fromString(feePayer)))
      .addHbarTransfer(buyerAccountId, Hbar.fromTinybars((-amount).toString()))
      .addHbarTransfer(req.payTo, Hbar.fromTinybars(amount.toString()))
      .freezeWith(client);
    const signed = await tx.sign(PrivateKey.fromStringECDSA(buyerKey));
    const payload = { x402Version: 1, scheme: req.scheme, network: req.network, payload: { transaction: Buffer.from(signed.toBytes()).toString('base64') } };
    return Buffer.from(JSON.stringify(payload)).toString('base64');
  }
}
