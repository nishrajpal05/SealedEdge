import { z } from 'zod';

export const Hex64 = z.string().regex(/^[0-9a-f]{64}$/, 'expected 64 lowercase hex chars');
export const EntityId = z.string().regex(/^\d+\.\d+\.\d+$/, 'expected Hedera id like 0.0.1234');
const UIntString = z.string().regex(/^\d+$/, 'expected unsigned integer string');
const Pct = z.number().min(0).max(100);

export const PairSpec = z
  .object({
    venue: z.literal('saucerswap-v1'),
    poolContractId: EntityId,
    whbarTokenId: EntityId,
    assetTokenId: EntityId,
    assetSymbol: z.string().min(1),
    assetDecimals: z.number().int().min(0).max(18),
  })
  .strict();

export const StrategySpec = z
  .object({
    v: z.literal(1),
    name: z.string().min(1),
    type: z.enum(['momentum', 'mean-reversion']),
    pair: PairSpec,
    params: z.record(z.string(), z.number()),
    sizing: z
      .object({
        type: z.literal('fixed-hbar'),
        hbarPerTrade: z.number().positive(),
        capitalHbar: z.number().positive(),
      })
      .strict(),
    intervalSec: z.number().int().positive(),
    band: z.object({ maxDrawdownPct: Pct, maxPositionPct: Pct }).strict(),
  })
  .strict();
export type StrategySpec = z.infer<typeof StrategySpec>;

export const Snapshot = z
  .object({
    v: z.literal(1),
    sellerId: z.string().min(1),
    seq: z.number().int().positive(),
    asOf: z.number().int().nonnegative(),
    assetTokenId: EntityId,
    pool: z.object({ reserveHbar: UIntString, reserveAsset: UIntString }).strict(),
    /** HBAR per one whole asset token, oldest first, last element is the current sample. */
    prices: z.array(z.number().positive()).min(1),
    position: z.object({ hbarTinybar: UIntString, assetUnits: UIntString }).strict(),
  })
  .strict();
export type Snapshot = z.infer<typeof Snapshot>;

export const Decision = z
  .object({
    v: z.literal(1),
    action: z.enum(['BUY', 'SELL', 'HOLD']),
   
    sizeIn: UIntString,
    
    inAsset: z.string().min(1),
    reason: z.string().min(1),
    metrics: z.record(z.string(), z.number()),
  })
  .strict();
export type Decision = z.infer<typeof Decision>;

export const CommitMessage = z
  .object({
    v: z.literal(1),
    t: z.literal('commit'),
    sellerId: z.string().min(1),
    seq: z.number().int().positive(),
    snapshotHash: Hex64,
    decisionHash: Hex64,
    specHash: Hex64,
    ts: z.number().int().nonnegative(),
  })
  .strict();
export type CommitMessage = z.infer<typeof CommitMessage>;

export const PostTradeMessage = z
  .object({
    v: z.literal(1),
    t: z.literal('posttrade'),
    sellerId: z.string().min(1),
    seq: z.number().int().positive(),
    decisionHash: Hex64,
    action: z.enum(['BUY', 'SELL', 'HOLD']),
    status: z.enum(['none', 'executed', 'skipped', 'failed']),
    txId: z.string().optional(),
    amountIn: UIntString.optional(),
    amountOut: UIntString.optional(),
    note: z.string().max(200).optional(),
    ts: z.number().int().nonnegative(),
  })
  .strict();
export type PostTradeMessage = z.infer<typeof PostTradeMessage>;

export const DecisionLogMessage = z.object({
  v: z.literal(1), t: z.literal('decision'), buyerId: z.string().min(1), seq: z.number().int().positive(),
  seller: z.string().min(1), action: z.enum(['buy', 'sell', 'skip', 'drop', 'pause', 'resume']),
  hbarTinybar: UIntString.optional(), sellerSeq: z.number().int().positive().optional(),
  reason: z.string().max(400), ts: z.number().int().nonnegative(),
}).strict();
export type DecisionLogMessage = z.infer<typeof DecisionLogMessage>;

export const ReceiptMessage = z.object({
  v: z.literal(1), t: z.literal('receipt'), buyerId: z.string().min(1), seller: z.string().min(1),
  sellerSeq: z.number().int().positive(), txId: z.string(), amountTinybar: UIntString,
  rail: z.enum(['x402', 'transfer-fallback']), ts: z.number().int().nonnegative(),
}).strict();
export type ReceiptMessage = z.infer<typeof ReceiptMessage>;

export const HcsMessage = z.discriminatedUnion('t', [CommitMessage, PostTradeMessage, DecisionLogMessage, ReceiptMessage]);
export type HcsMessage = z.infer<typeof HcsMessage>;

export interface Stamped<T> {
  msg: T;
  
  consensusTimestamp: string;
  sequenceNumber: number;
}

export function parseHcsMessage(raw: string): HcsMessage {
  return HcsMessage.parse(JSON.parse(raw));
}
