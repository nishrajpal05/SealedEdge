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
