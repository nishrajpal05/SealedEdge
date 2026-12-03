
export class ExternalCallError extends Error {
  constructor(
    readonly call: string,
    readonly status: string | number,
    readonly detail: string,
    readonly retryable = false,
  ) {
    super(`${call} failed (status=${status}): ${detail}`);
    this.name = 'ExternalCallError';
  }
}

export function describeError(err: unknown): string {
  if (err instanceof ExternalCallError) return `call=${err.call} status=${err.status} message=${err.detail}`;
  if (err && typeof err === 'object') {
    const e = err as { status?: unknown; code?: unknown; shortMessage?: unknown; reason?: unknown; message?: unknown };
    const status = e.status !== undefined ? String(e.status) : e.code !== undefined ? String(e.code) : undefined;
    const message = String(e.shortMessage ?? e.reason ?? e.message ?? err);
    return status ? `status=${status} message=${message}` : `message=${message}`;
  }
  return `message=${String(err)}`;
}
