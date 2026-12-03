import { SellerListItem, SellerReport } from '@sealededge/core/browser';
import { z } from 'zod';

const base = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';

async function get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const res = await fetch(`${base}${path}`);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${(body as { error?: string } | null)?.error ?? res.statusText}`);
  return schema.parse(body);
}

export const fetchSellers = () => get('/api/sellers', z.array(SellerListItem));
export const fetchReport = (name: string) => get(`/api/sellers/${encodeURIComponent(name)}/report`, SellerReport);
