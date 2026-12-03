import { tsToMs } from '@sealededge/core/browser';

export const shortHash = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;

export function formatTs(ts: string): string {
  const d = new Date(tsToMs(ts));
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function formatDate(ts: string): string {
  return new Date(tsToMs(ts)).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function formatLead(nanos: string): string {
  const n = BigInt(nanos);
  const sign = n < 0n ? '−' : '+';
  const abs = n < 0n ? -n : n;
  return `${sign}${(Number(abs / 1_000_000n) / 1000).toFixed(2)}s`;
}

export const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}%`);

const dashTx = (txId: string) => txId.replace(/^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/, '$1-$2-$3');
export const hashscanTx = (idOrTs: string) => `https://hashscan.io/testnet/transaction/${dashTx(idOrTs)}`;
export const hashscanTopic = (topicId: string) => `https://hashscan.io/testnet/topic/${topicId}`;
export const mirrorMessageUrl = (topicId: string, ts: string) =>
  `https://testnet.mirrornode.hedera.com/api/v1/topics/${topicId}/messages?timestamp=eq:${ts}`;
