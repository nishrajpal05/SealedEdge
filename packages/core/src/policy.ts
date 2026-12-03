import { ExternalCallError } from './errors';

export interface PolicyOptions {
  timeoutMs?: number;
  retries?: number;
  backoffMs?: number;
  maxBackoffMs?: number;
  
  sleep?: (ms: number) => Promise<void>;
  isRetryable?: (err: unknown) => boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function defaultIsRetryable(err: unknown): boolean {
  if (err instanceof ExternalCallError) return err.retryable;
  const status = String((err as { status?: unknown })?.status ?? '');
 
  return ['BUSY', 'PLATFORM_NOT_ACTIVE', 'PLATFORM_TRANSACTION_NOT_CREATED', 'UNAVAILABLE'].includes(status);
}


export async function withPolicy<T>(label: string, fn: () => Promise<T>, opts: PolicyOptions = {}): Promise<T> {
  const { timeoutMs = 15_000, retries = 3, backoffMs = 500, maxBackoffMs = 8_000 } = opts;
  const sleep = opts.sleep ?? defaultSleep;
  const retryable = opts.isRetryable ?? defaultIsRetryable;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await withTimeout(label, fn(), timeoutMs);
    } catch (err) {
      lastErr = err;
      if (attempt === retries || !retryable(err)) break;
      await sleep(Math.min(maxBackoffMs, backoffMs * 2 ** attempt));
    }
  }
  throw lastErr;
}

function withTimeout<T>(label: string, p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ExternalCallError(label, 'TIMEOUT', `no response after ${ms}ms`, true)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}
