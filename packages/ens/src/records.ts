import { z } from 'zod';
import { EntityId, Hex64 } from '@sealededge/core';
import { RECORD_KEYS } from './constants';

const jsonField = <T extends z.ZodTypeAny>(schema: T) => z.string().transform((s, ctx) => {
  try { return schema.parse(JSON.parse(s)) as z.infer<T>; }
  catch { ctx.addIssue({ code: 'custom', message: 'invalid JSON record' }); return z.NEVER; }
});

export const SellerRecordsInput = z.object({
  capabilities: z.object({ strategy: z.string(), pair: z.string(), intervalSec: z.number(), delivery: z.string(), capitalHbar: z.number().positive(), assetTokenId: EntityId }).strict(),
  endpoint: z.string().url(), agent: z.string().regex(/^hedera:testnet:\d+\.\d+\.\d+$/),
  band: z.object({ maxDrawdownPct: z.number(), maxPositionPct: z.number() }).strict(),
  price: z.object({ asset: z.literal('HBAR'), amount: z.string().regex(/^\d+(\.\d+)?$/) }).strict(),
  topicId: EntityId, seal: Hex64,
}).strict();
export type SellerRecordsInput = z.infer<typeof SellerRecordsInput>;

export function encodeSellerRecords(r: SellerRecordsInput): Record<string, string> {
  const v = SellerRecordsInput.parse(r);
  return {
    [RECORD_KEYS.capabilities]: JSON.stringify(v.capabilities), [RECORD_KEYS.endpoint]: v.endpoint,
    [RECORD_KEYS.agent]: v.agent, [RECORD_KEYS.band]: JSON.stringify(v.band),
    [RECORD_KEYS.price]: JSON.stringify(v.price), [RECORD_KEYS.topic]: v.topicId, [RECORD_KEYS.seal]: v.seal,
  };
}
const Decoded = z.object({
  capabilities: jsonField(SellerRecordsInput.shape.capabilities), endpoint: SellerRecordsInput.shape.endpoint,
  agent: SellerRecordsInput.shape.agent, band: jsonField(SellerRecordsInput.shape.band),
  price: jsonField(SellerRecordsInput.shape.price), topicId: EntityId, seal: Hex64,
});
export function decodeSellerRecords(raw: Record<string, string>): { ok: true; value: SellerRecordsInput } | { ok: false; error: string } {
  const res = Decoded.safeParse({ capabilities: raw[RECORD_KEYS.capabilities], endpoint: raw[RECORD_KEYS.endpoint], agent: raw[RECORD_KEYS.agent], band: raw[RECORD_KEYS.band], price: raw[RECORD_KEYS.price], topicId: raw[RECORD_KEYS.topic], seal: raw[RECORD_KEYS.seal] });
  if (res.success) return { ok: true, value: res.data };
  const issue = res.error.issues[0];
  return { ok: false, error: `${issue?.path.join('.')}: ${issue?.message}` };
}