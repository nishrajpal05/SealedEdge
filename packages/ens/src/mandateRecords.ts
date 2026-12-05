import { Mandate } from '@sealededge/core/browser';
import { MANDATE_KEYS } from './constants';

/** Owner-facing defaults written once by setup:ens. Conservative, and NOT paused so a demo can run. */
export const DEFAULT_MANDATE: Mandate = { maxPerStrategy: 10, maxDrawdownPct: 15, paused: false };

export function parseMandate(raw: Record<string, string>): { ok: true; value: Mandate } | { ok: false; error: string } {
  const res = Mandate.safeParse({
    maxPerStrategy: Number(raw[MANDATE_KEYS.maxPerStrategy]),
    maxDrawdownPct: Number(raw[MANDATE_KEYS.maxDrawdownPct]),
    paused: raw[MANDATE_KEYS.paused] === 'true',
  });
  if (!res.success) return { ok: false, error: `${res.error.issues[0]?.path.join('.')}: ${res.error.issues[0]?.message}` };
  if (raw[MANDATE_KEYS.paused] !== 'true' && raw[MANDATE_KEYS.paused] !== 'false') return { ok: false, error: 'paused must be "true" or "false"' };
  return { ok: true, value: res.data };
}

export function encodeMandate(m: Mandate): Record<string, string> {
  const v = Mandate.parse(m);
  return {
    [MANDATE_KEYS.maxPerStrategy]: String(v.maxPerStrategy),
    [MANDATE_KEYS.maxDrawdownPct]: String(v.maxDrawdownPct),
    [MANDATE_KEYS.paused]: String(v.paused),
  };
}
