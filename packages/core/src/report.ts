import { z } from 'zod';

export const CycleStatus = z.enum(['verified', 'failed', 'hold', 'pending']);
export type CycleStatus = z.infer<typeof CycleStatus>;

export const CycleVerdict = z.object({
  seq: z.number().int(),
  action: z.enum(['BUY', 'SELL', 'HOLD']).nullable(),
  status: CycleStatus,
  commitTs: z.string().nullable(),
  commitHashes: z.object({ snapshotHash: z.string(), decisionHash: z.string(), specHash: z.string() }).nullable(),
  postTradeTs: z.string().nullable(),
  txId: z.string().nullable(),
  execTs: z.string().nullable(),
  
  leadNanos: z.string().nullable(),
  checks: z.object({
    committedBeforeExecuted: z.boolean().nullable(),
    bindingOk: z.boolean().nullable(),
    executionMatch: z.boolean().nullable(),
    specConsistent: z.boolean(),
  }),
  notes: z.array(z.string()),
});
export type CycleVerdict = z.infer<typeof CycleVerdict>;

export const ReportSummary = z.object({
  cycles: z.number().int(),
  executed: z.number().int(),
  held: z.number().int(),
  verified: z.number().int(),
  failed: z.number().int(),
  pending: z.number().int(),
  preCommitRatio: z.number().nullable(),
  executionMatchRatio: z.number().nullable(),
  specConsistent: z.boolean(),
  specHashes: z.array(z.string()),
  firstCommitTs: z.string().nullable(),
  lastCommitTs: z.string().nullable(),
});
export type ReportSummary = z.infer<typeof ReportSummary>;

export const SellerReport = z.object({
  seller: z.object({
    name: z.string(),
    topicId: z.string(),
    accountId: z.string().nullable(),
    source: z.enum(['ens', 'env-fallback']),
    sealHash: z.string().nullable(),
    sealMatchesCommits: z.boolean().nullable(),
    records: z.record(z.string(), z.string()),
  }),
  summary: ReportSummary,
  cycles: z.array(CycleVerdict),
  anomalies: z.array(z.string()),
  generatedAt: z.number().int(),
});
export type SellerReport = z.infer<typeof SellerReport>;

export const SellerListItem = z.object({
  name: z.string(),
  topicId: z.string().nullable(),
  source: z.enum(['ens', 'env-fallback']),
  sealHash: z.string().nullable(),
});
export type SellerListItem = z.infer<typeof SellerListItem>;

export const MarketRow = z.object({ name: z.string(), source: z.enum(['ens', 'env-fallback']), score: z.number(), provisional: z.boolean(), returnPct: z.number().nullable(), maxDrawdownPct: z.number(), band: z.object({ maxDrawdownPct: z.number(), maxPositionPct: z.number() }), decisions: z.number().int(), executed: z.number().int(), preCommitRatio: z.number().nullable(), executionMatchRatio: z.number().nullable(), sealMismatch: z.boolean() });
export type MarketRow = z.infer<typeof MarketRow>;
export const ReplayRow = z.object({ seq: z.number().int(), committed: z.boolean(), snapshotHashOk: z.boolean(), decisionHashOk: z.boolean(), specHashOk: z.boolean(), reproduced: z.boolean(), match: z.boolean() });
export const ReplayResponse = z.discriminatedUnion('revealed', [z.object({ revealed: z.literal(false), reason: z.string() }), z.object({ revealed: z.literal(true), result: z.object({ specHash: z.string(), rows: z.array(ReplayRow), matched: z.number().int(), mismatched: z.number().int() }) })]);
export type ReplayResponse = z.infer<typeof ReplayResponse>;

export const SoakStatus = z.object({
  state: z.enum(['idle', 'starting', 'running', 'verifying', 'passed', 'failed']),
  startedAt: z.number().int().nullable(),
  updatedAt: z.number().int(),
  durationMinutes: z.number().positive().nullable(),
  expectedCycles: z.number().int().nonnegative().nullable(),
  completedCycles: z.number().int().nonnegative(),
  driverCycles: z.number().int().nonnegative(),
  driverTrades: z.number().int().nonnegative(),
  latestCycle: z.object({
    seq: z.number().int().positive(), action: z.enum(['BUY', 'SELL', 'HOLD']),
    swapStatus: z.enum(['none', 'executed', 'skipped', 'failed']), momentumBps: z.number().nullable(), note: z.string().nullable(),
  }).nullable(),
  events: z.array(z.object({ at: z.number().int(), level: z.enum(['info', 'pass', 'fail']), message: z.string().max(240) })).max(16),
  checks: z.array(z.object({ name: z.string().max(120), passed: z.boolean(), detail: z.string().max(240) })).max(24),
  error: z.string().max(240).nullable(),
}).strict();
export type SoakStatus = z.infer<typeof SoakStatus>;
