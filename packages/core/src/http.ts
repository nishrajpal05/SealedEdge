import type { ZodType, ZodTypeDef } from 'zod';
import { ExternalCallError } from './errors';
import { withPolicy, type PolicyOptions } from './policy';

export interface FetchJsonOptions extends PolicyOptions {
  call: string;
  method?: 'GET' | 'POST';
  body?: unknown;
  headers?: Record<string, string>;
 
  nullOn?: number[];
}


export async function fetchJson<T>(url: string, schema: ZodType<T, ZodTypeDef, unknown>, opts: FetchJsonOptions): Promise<T | null> {
  return withPolicy(
    opts.call,
    async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15_000);
      let res: Response;
      try {
        res = await fetch(url, {
          method: opts.method ?? 'GET',
          headers: { accept: 'application/json', ...(opts.body ? { 'content-type': 'application/json' } : {}), ...opts.headers },
          body: opts.body ? JSON.stringify(opts.body) : undefined,
          signal: controller.signal,
        });
      } catch (err) {
        throw new ExternalCallError(opts.call, 'NETWORK', String((err as Error).message ?? err), true);
      } finally {
        clearTimeout(timer);
      }
      if (opts.nullOn?.includes(res.status)) return null;
      const text = await res.text();
      if (!res.ok) {
        throw new ExternalCallError(opts.call, res.status, text.slice(0, 300), res.status >= 500 || res.status === 429);
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw new ExternalCallError(opts.call, res.status, `response is not JSON: ${text.slice(0, 120)}`);
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new ExternalCallError(opts.call, res.status, `unexpected response shape at ${issue?.path.join('.')}: ${issue?.message}`);
      }
      return parsed.data;
    },
    opts,
  );
}
