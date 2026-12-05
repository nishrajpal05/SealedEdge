import { MarketRow, ReplayResponse, SellerListItem, SellerReport, SoakStatus } from '@sealededge/core/browser';
import { z } from 'zod';

const env = import.meta.env as Record<string, string | undefined>;
const base = env.VITE_API_URL?.replace(/\/$/, '') ?? '';
export const buyerBase = env.VITE_BUYER_URL?.replace(/\/$/, '') ?? 'http://localhost:8810';

async function get<T>(url: string, schema: z.ZodType<T>): Promise<T> {
  const res = await fetch(url);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${url}: ${res.status} ${(body as { error?: string } | null)?.error ?? res.statusText}`);
  return schema.parse(body);
}

export const fetchSellers = () => get(`${base}/api/sellers`, z.array(SellerListItem));
export const fetchMarket = () => get(`${base}/api/market`, z.array(MarketRow));
export const fetchReport = (name: string) => get(`${base}/api/sellers/${encodeURIComponent(name)}/report`, SellerReport);
export const fetchReplay = (name: string) => get(`${base}/api/sellers/${encodeURIComponent(name)}/replay`, ReplayResponse);
export const fetchSoakStatus = () => get(`${base}/api/soak`, SoakStatus);

const BuyerStatus = z.object({
  mandateName: z.string(),
  mandate: z.union([z.object({ maxPerStrategy: z.number(), maxDrawdownPct: z.number(), paused: z.boolean() }), z.object({ error: z.string() })]),
  killed: z.boolean(),
  dropped: z.record(z.string(), z.string()),
  holdings: z.record(z.string(), z.string()),
  recent: z.array(z.object({ seq: z.number(), seller: z.string(), action: z.string(), reason: z.string(), ts: z.number() })),
  llmSpendUsd: z.number(),
});
export type BuyerStatus = z.infer<typeof BuyerStatus>;
export const fetchBuyer = () => get(`${buyerBase}/status`, BuyerStatus);

export async function setKill(token: string, killed: boolean): Promise<void> {
  const res = await fetch(`${buyerBase}/control/${killed ? 'kill' : 'resume'}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(res.status === 401 ? 'wrong control token' : `buyer answered ${res.status}`);
}
