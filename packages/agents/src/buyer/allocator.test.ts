import { describe, expect, it } from 'vitest';
import { createLogger } from '@sealededge/core';
import { LlmAllocator, clampToRules, ruleAllocate, type SellerView } from './allocator';

const mandate = { maxPerStrategy: 10, maxDrawdownPct: 15, paused: false };
const view = (over: Partial<SellerView>): SellerView => ({ name: 'a', score: 80, provisional: false, dropped: false, returnPct: 1, drawdownPct: 1, currentExposureHbar: 0, ...over });
const log = createLogger('t', {}, () => {});
const spend = () => {
  let v = 0;
  return { get: () => v, add: async (x: number) => void (v += x) };
};

describe('allocator', () => {
  it('rules scale budget by score, halve provisional, and zero dropped or low-score sellers', () => {
    const r = ruleAllocate([view({}), view({ name: 'b', provisional: true }), view({ name: 'c', dropped: true }), view({ name: 'd', score: 30 })], mandate);
    expect(r.map((x) => x.budgetHbar)).toEqual([8, 4, 0, 0]);
  });
  it('LLM output can lower but never raise a budget, and cannot revive a dropped seller', () => {
    const rules = ruleAllocate([view({}), view({ name: 'c', dropped: true })], mandate);
    const out = clampToRules([{ name: 'a', budgetHbar: 999, reason: 'greedy' }, { name: 'c', budgetHbar: 5, reason: 'revive' }], rules);
    expect(out.map((x) => x.budgetHbar)).toEqual([8, 0]);
    expect(clampToRules([{ name: 'a', budgetHbar: 2, reason: 'cautious' }], rules)[0]!.budgetHbar).toBe(2);
  });
  it('uses the LLM answer when valid, clamped', async () => {
    const llm = { estimateCostUsd: () => 0.001, complete: async () => ({ text: '{"allocations":[{"name":"a","budgetHbar":50,"reason":"strong"}]}', costUsd: 0.001 }) };
    const res = await new LlmAllocator(llm, spend(), { spendCapUsd: 1, maxTokensPerCycle: 500 }, log).allocate([view({})], mandate);
    expect(res.source).toBe('llm');
    expect(res.allocations[0]!.budgetHbar).toBe(8);
  });
  it('falls back to rules when the LLM fails or returns junk', async () => {
    const boom = { estimateCostUsd: () => 0, complete: async () => { throw new Error('503'); } };
    expect((await new LlmAllocator(boom, spend(), { spendCapUsd: 1, maxTokensPerCycle: 500 }, log).allocate([view({})], mandate)).source).toBe('rules');
    const junk = { estimateCostUsd: () => 0, complete: async () => ({ text: 'no json', costUsd: 0 }) };
    expect((await new LlmAllocator(junk, spend(), { spendCapUsd: 1, maxTokensPerCycle: 500 }, log).allocate([view({})], mandate)).source).toBe('rules');
  });
  it('stops calling the LLM once the spend cap is reached', async () => {
    let calls = 0;
    const llm = { estimateCostUsd: () => 0.5, complete: async () => (calls++, { text: '{"allocations":[]}', costUsd: 0.5 }) };
    const s = spend();
    const a = new LlmAllocator(llm, s, { spendCapUsd: 0.6, maxTokensPerCycle: 500 }, log);
    await a.allocate([view({})], mandate);
    const second = await a.allocate([view({})], mandate);
    expect(calls).toBe(1);
    expect(second.source).toBe('rules');
  });
});
