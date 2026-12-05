import { describe, expect, it } from 'vitest';
import { labelRegisteredEventSnippet } from '@ensdomains/ensjs-abi/v2/userRegistry';
import { encodeEventTopics } from 'viem';
import { RECORD_KEYS } from './constants';
import { directSubnames, dnsDecode } from './nodes';
import { decodeSellerRecords, encodeSellerRecords, type SellerRecordsInput } from './records';
import { isSealed } from './admin';

const dns = (name: string) => {
  const out: number[] = [];
  for (const l of name.split('.')) out.push(l.length, ...new TextEncoder().encode(l));
  return Uint8Array.from([...out, 0]);
};

const input: SellerRecordsInput = {
  capabilities: { strategy: 'momentum', pair: 'HBAR/USDC', intervalSec: 60, delivery: 'paid-decision', capitalHbar: 20, assetTokenId: '0.0.100' },
  endpoint: 'https://api.example.com',
  agent: 'hedera:testnet:0.0.1234',
  band: { maxDrawdownPct: 20, maxPositionPct: 75 },
  price: { asset: 'HBAR', amount: '0.05' },
  topicId: '0.0.4321',
  seal: 'a'.repeat(64),
};

describe('ens helpers', () => {
  it('decodes DNS wire names and keeps only direct subnames of the root', () => {
    expect(dnsDecode(dns('momentum.sealededge.eth'))).toBe('momentum.sealededge.eth');
    const names = ['momentum.sealededge.eth', 'x.momentum.sealededge.eth', 'other.eth', 'Momentum.sealededge.eth', 'meanrev.sealededge.eth'];
    expect(directSubnames('sealededge.eth', names)).toEqual(['meanrev.sealededge.eth', 'momentum.sealededge.eth']);
  });
  it('round-trips seller records', () => {
    const raw = encodeSellerRecords(input);
    expect(raw[RECORD_KEYS.seal]).toBe('a'.repeat(64));
    const back = decodeSellerRecords(raw);
    expect(back).toEqual({ ok: true, value: input });
  });
  it('reports which record is invalid', () => {
    const raw = { ...encodeSellerRecords(input), [RECORD_KEYS.band]: 'nope' };
    const back = decodeSellerRecords(raw);
    expect(back.ok).toBe(false);
    expect(back.ok === false && back.error).toMatch(/band/);
  });
  it('reports sealed only when each ENSv2 chain-state check passes', () => {
    const checks = { ownerIsDead: true, parentCannotControl: true, cannotTransfer: true, cannotSetResolver: true, writeBlocked: true };
    expect(isSealed(checks)).toBe(true);
    for (const key of Object.keys(checks) as (keyof typeof checks)[]) {
      expect(isSealed({ ...checks, [key]: false })).toBe(false);
    }
  });
  it('encodes LabelRegistered event topics directly from userRegistry ABI snippet', () => {
    const topics = encodeEventTopics({ abi: labelRegisteredEventSnippet });
    expect(topics).toHaveLength(1);
    expect(topics[0]).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
