import { describe, expect, it } from 'vitest';
import { MANDATE_KEYS } from './constants';
import { encodeMandate, parseMandate } from './mandateRecords';

describe('mandate records', () => {
  it('round-trips', () => {
    const m = { maxPerStrategy: 12.5, maxDrawdownPct: 10, paused: true };
    expect(parseMandate(encodeMandate(m))).toEqual({ ok: true, value: m });
  });
  it('rejects garbage so the buyer can fail safe', () => {
    expect(parseMandate({}).ok).toBe(false);
    expect(parseMandate({ [MANDATE_KEYS.maxPerStrategy]: '5', [MANDATE_KEYS.maxDrawdownPct]: '10', [MANDATE_KEYS.paused]: 'maybe' }).ok).toBe(false);
    expect(parseMandate({ [MANDATE_KEYS.maxPerStrategy]: '-1', [MANDATE_KEYS.maxDrawdownPct]: '10', [MANDATE_KEYS.paused]: 'false' }).ok).toBe(false);
  });
});
