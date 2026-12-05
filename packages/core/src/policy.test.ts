import { describe, expect, it, vi } from 'vitest';
import { ExternalCallError, describeError } from './errors';
import { withPolicy } from './policy';

const noSleep = async () => {};

describe('withPolicy', () => {
  it('retries retryable errors then succeeds', async () => {
    const fn = vi.fn().mockRejectedValueOnce(new ExternalCallError('x', 503, 'down', true)).mockResolvedValue('ok');
    await expect(withPolicy('x', fn, { sleep: noSleep })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(2);
  });
  it('does not retry non-retryable errors', async () => {
    const fn = vi.fn().mockRejectedValue(new ExternalCallError('x', 400, 'bad', false));
    await expect(withPolicy('x', fn, { sleep: noSleep })).rejects.toThrow(/status=400/);
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('gives up after the retry budget', async () => {
    const fn = vi.fn().mockRejectedValue(new ExternalCallError('x', 500, 'boom', true));
    await expect(withPolicy('x', fn, { retries: 2, sleep: noSleep })).rejects.toThrow(/boom/);
    expect(fn).toHaveBeenCalledTimes(3);
  });
  it('times out a hanging call with a specific error', async () => {
    const fn = () => new Promise<never>(() => {});
    await expect(withPolicy('slow', fn, { timeoutMs: 10, retries: 0 })).rejects.toThrow(/slow failed \(status=TIMEOUT\)/);
  });
  it('describeError reports call, status, message', () => {
    expect(describeError(new ExternalCallError('mirror.get', 404, 'not found'))).toBe('call=mirror.get status=404 message=not found');
  });
});
