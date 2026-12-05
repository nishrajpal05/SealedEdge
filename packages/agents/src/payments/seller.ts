import { z } from 'zod';
import { fetchJson } from '@sealededge/core';
import { isValidTxId, type MirrorClient } from '@sealededge/hedera';
import type { FallbackRequirements, X402Requirements } from './types';

export type PaymentCheck = { ok: true; rail: 'x402' | 'transfer-fallback'; ref: string } | { ok: false; reason: string };

const VerifyRes = z.object({ isValid: z.boolean(), invalidReason: z.string().nullish() });
const SettleRes = z.object({ success: z.boolean(), transaction: z.string().nullish(), errorReason: z.string().nullish() });

/** Simulated/unverified Hedera x402 client; no live facilitator has been confirmed. */
export class FacilitatorClient {
  constructor(private readonly baseUrl: string) {}

  async verifyAndSettle(paymentHeader: string, requirements: X402Requirements): Promise<PaymentCheck> {
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(paymentHeader, 'base64').toString('utf8'));
    } catch {
      return { ok: false, reason: 'X-PAYMENT is not base64 JSON' };
    }
    const body = { x402Version: 1, paymentPayload: payload, paymentRequirements: requirements };
    const base = this.baseUrl.replace(/\/$/, '');
    const v = await fetchJson(`${base}/verify`, VerifyRes, { call: 'x402.verify', method: 'POST', body, retries: 1 });
    if (!v?.isValid) return { ok: false, reason: `facilitator rejected payment: ${v?.invalidReason ?? 'invalid'}` };
    const s = await fetchJson(`${base}/settle`, SettleRes, { call: 'x402.settle', method: 'POST', body, retries: 0 });
    return s?.success ? { ok: true, rail: 'x402', ref: s.transaction ?? 'settled' } : { ok: false, reason: `settlement failed: ${s?.errorReason ?? 'unknown'}` };
  }
}

/** Verifies a plain HBAR transfer on the mirror node: succeeded, paid >= amount to the seller, memo binds it to this decision. */
export async function verifyTransferPayment(mirror: MirrorClient, txId: string, req: FallbackRequirements): Promise<PaymentCheck> {
  if (!isValidTxId(txId)) return { ok: false, reason: 'invalid payment transaction id format' };
  let records;
  try {
    records = await mirror.awaitTransaction(txId, 20_000);
  } catch {
    return { ok: false, reason: 'payment transaction not found on the mirror node' };
  }
  const parent = records.find((r) => (r.nonce ?? 0) === 0) ?? records[0]!;
  if (parent.result !== 'SUCCESS') return { ok: false, reason: `payment transaction result ${parent.result}` };
  const memo = Buffer.from(parent.memo_base64 ?? '', 'base64').toString('utf8');
  if (memo !== req.memo) return { ok: false, reason: 'payment memo does not match this decision' };
  const paid = records.flatMap((r) => r.transfers).filter((t) => t.account === req.payTo).reduce((a, t) => a + BigInt(t.amount), 0n);
  if (paid < BigInt(req.amountTinybar)) return { ok: false, reason: `paid ${paid} tinybar, price is ${req.amountTinybar}` };
  return { ok: true, rail: 'transfer-fallback', ref: txId };
}
