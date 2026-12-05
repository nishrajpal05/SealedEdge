import { describe, expect, it } from 'vitest';
import { canonicalize } from './canonical';
import { hashOf, sha256Hex } from './hash';

describe('canonicalize', () => {
  it('is independent of key order at every depth', () => {
    const a = { b: 1, a: { y: [1, { d: 4, c: 3 }], x: 'z' } };
    const b = { a: { x: 'z', y: [1, { c: 3, d: 4 }] }, b: 1 };
    expect(canonicalize(a)).toBe(canonicalize(b));
    expect(canonicalize(a)).toBe('{"a":{"x":"z","y":[1,{"c":3,"d":4}]},"b":1}');
  });
  it('sorts integer-like keys as strings, not numerically', () => {
    expect(canonicalize({ 10: 'a', 2: 'b' })).toBe('{"10":"a","2":"b"}');
  });
  it('rejects values without a stable form', () => {
    expect(() => canonicalize({ a: undefined })).toThrow(/undefined/);
    expect(() => canonicalize(NaN)).toThrow(/non-finite/);
    expect(() => canonicalize({ a: 1n })).toThrow(/unsupported/);
  });
  it('keeps array order', () => {
    expect(canonicalize([2, 1])).not.toBe(canonicalize([1, 2]));
  });
});

describe('hashOf', () => {
  it('matches a known SHA-256 vector', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('is deterministic and key-order independent', () => {
    expect(hashOf({ a: 1, b: 2 })).toBe(hashOf({ b: 2, a: 1 }));
  });
  it('detects any single-field tamper', () => {
    const rec = { snapshot: { price: 1.5, seq: 3 }, decision: { action: 'BUY', sizeIn: '100' } };
    const base = hashOf(rec);
    expect(hashOf({ ...rec, decision: { ...rec.decision, action: 'SELL' } })).not.toBe(base);
    expect(hashOf({ ...rec, snapshot: { ...rec.snapshot, price: 1.5000001 } })).not.toBe(base);
  });
});
