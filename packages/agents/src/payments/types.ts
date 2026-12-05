import { z } from 'zod';

/** x402 payment requirements for Hedera (scheme "exact"). Facilitator support is optional and verified at run time. */
export const X402Requirements = z.object({
  scheme: z.literal('exact'),
  network: z.string(),
  maxAmountRequired: z.string().regex(/^\d+$/),
  resource: z.string(),
  payTo: z.string(),
  asset: z.string(),
  extra: z.record(z.string(), z.unknown()).optional(),
});
export type X402Requirements = z.infer<typeof X402Requirements>;

export const FallbackRequirements = z.object({
  rail: z.literal('transfer'),
  payTo: z.string(),
  amountTinybar: z.string().regex(/^\d+$/),
  /** Must be in the transfer memo so the payment is bound to this decision. */
  memo: z.string(),
});
export type FallbackRequirements = z.infer<typeof FallbackRequirements>;

export const PaymentRequired = z.object({
  /** Simulated until the Hedera x402 payload is verified against a live facilitator. */
  x402Status: z.literal('simulated'),
  x402Version: z.literal(1),
  accepts: z.array(X402Requirements),
  fallback: FallbackRequirements,
});
export type PaymentRequired = z.infer<typeof PaymentRequired>;

export const DeliveredDecision = z.object({
  seq: z.number().int(),
  snapshot: z.unknown(),
  decision: z.unknown(),
});
export type DeliveredDecision = z.infer<typeof DeliveredDecision>;

export const paymentMemo = (sellerId: string, seq: number) => `sealededge:${sellerId}:${seq}`;
