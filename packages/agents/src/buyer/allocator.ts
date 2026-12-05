import { z } from 'zod';
import type { Mandate, Logger } from '@sealededge/core';

export interface SellerView {
  name: string;
  score: number;
  provisional: boolean;
  dropped: boolean;
  returnPct: number | null;
  drawdownPct: number;
  currentExposureHbar: number;
}

export interface Allocation {
  name: string;
  /** Max HBAR exposure the buyer may hold in this seller's strategy. */
  budgetHbar: number;
  reason: string;
}

export interface AllocationResult {
  allocations: Allocation[];
  source: 'rules' | 'llm';
  note: string;
}

export interface Allocator {
  allocate(views: SellerView[], mandate: Mandate): Promise<AllocationResult>;
}

export const MIN_SCORE_TO_BUY = 50;

/** Deterministic allocation from scores. Also the fallback when the LLM is unavailable and the ceiling for the LLM. */
export function ruleAllocate(views: SellerView[], mandate: Mandate): Allocation[] {
  return views.map((v) => {
    if (v.dropped) return { name: v.name, budgetHbar: 0, reason: 'dropped' };
    if (v.score < MIN_SCORE_TO_BUY) return { name: v.name, budgetHbar: 0, reason: `score ${v.score} is below ${MIN_SCORE_TO_BUY}` };
    const scale = (v.score / 100) * (v.provisional ? 0.5 : 1);
    return { name: v.name, budgetHbar: round2(mandate.maxPerStrategy * scale), reason: `score ${v.score}${v.provisional ? ' (provisional, half size)' : ''}` };
  });
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Whatever the LLM says, it can only lower a rule-based budget, never raise it, and never revive a dropped seller. */
export function clampToRules(proposed: Allocation[], rules: Allocation[]): Allocation[] {
  return rules.map((r) => {
    const p = proposed.find((x) => x.name === r.name);
    if (!p || r.budgetHbar === 0) return r;
    const budget = Math.min(r.budgetHbar, Math.max(0, Number.isFinite(p.budgetHbar) ? p.budgetHbar : 0));
    return { name: r.name, budgetHbar: round2(budget), reason: p.reason.slice(0, 200) };
  });
}

export class RuleAllocator implements Allocator {
  async allocate(views: SellerView[], mandate: Mandate): Promise<AllocationResult> {
    return { allocations: ruleAllocate(views, mandate), source: 'rules', note: 'rule-based allocation from scores' };
  }
}

const LlmOut = z.object({
  allocations: z.array(z.object({ name: z.string(), budgetHbar: z.number(), reason: z.string() })),
});

export interface LlmPort {
  complete(system: string, user: string): Promise<{ text: string; costUsd: number }>;
  estimateCostUsd(inputTokens: number, outputTokens: number): number;
}

export interface SpendTracker {
  get(): number;
  add(usd: number): Promise<void>;
}

const SYSTEM = `You allocate a budget across trading-signal sellers for an automated buyer.
Reply with ONLY JSON: {"allocations":[{"name":string,"budgetHbar":number,"reason":string}]}.
budgetHbar is the max HBAR exposure for that seller. You may lower a seller's budget below the "ruleBudgetHbar" given, never raise it.
Prefer sellers with high score, low drawdown and consistent behaviour. Keep each reason under 25 words and plain language.`;

/** LLM-assisted allocation. Falls back to rules on any failure, spend-cap hit, or unparseable output. */
export class LlmAllocator implements Allocator {
  constructor(
    private readonly llm: LlmPort,
    private readonly spend: SpendTracker,
    private readonly cfg: { spendCapUsd: number; maxTokensPerCycle: number },
    private readonly log: Logger,
  ) {}

  async allocate(views: SellerView[], mandate: Mandate): Promise<AllocationResult> {
    const rules = ruleAllocate(views, mandate);
    const live = views.filter((v) => !v.dropped);
    if (live.length === 0) return { allocations: rules, source: 'rules', note: 'no active sellers' };
    if (this.spend.get() >= this.cfg.spendCapUsd) return { allocations: rules, source: 'rules', note: `LLM spend cap $${this.cfg.spendCapUsd} reached; using rules` };

    const user = JSON.stringify({
      maxPerStrategyHbar: mandate.maxPerStrategy,
      sellers: views.map((v) => ({ ...v, ruleBudgetHbar: rules.find((r) => r.name === v.name)?.budgetHbar ?? 0 })),
    });
    const estimate = this.llm.estimateCostUsd(Math.ceil((SYSTEM.length + user.length) / 3), this.cfg.maxTokensPerCycle);
    if (this.spend.get() + estimate > this.cfg.spendCapUsd) return { allocations: rules, source: 'rules', note: 'next LLM call could exceed the spend cap; using rules' };

    try {
      const res = await this.llm.complete(SYSTEM, user);
      await this.spend.add(res.costUsd);
      const json = /\{[\s\S]*\}/.exec(res.text)?.[0];
      const parsed = LlmOut.parse(JSON.parse(json ?? ''));
      return {
        allocations: clampToRules(parsed.allocations.map((a) => ({ name: a.name, budgetHbar: a.budgetHbar, reason: a.reason })), rules),
        source: 'llm',
        note: 'LLM-assisted allocation, clamped to rule-based limits',
      };
    } catch (err) {
      this.log.warn('LLM allocation failed, using rules', { error: String((err as Error).message) });
      return { allocations: rules, source: 'rules', note: `LLM failed (${String((err as Error).message).slice(0, 80)}); using rules` };
    }
  }
}
