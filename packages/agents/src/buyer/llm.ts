import { z } from 'zod';
import { fetchJson } from '@sealededge/core';

const Response = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }),
});

export interface LlmConfig {
  apiKey: string;
  model: string;
  maxTokensPerCycle: number;
  /** USD. Once cumulative spend reaches this the buyer stops calling the LLM and uses rules. */
  spendCapUsd: number;
  priceInPerMTok: number;
  priceOutPerMTok: number;
}

export interface LlmResult {
  text: string;
  costUsd: number;
}

/** Server-side only. The key never leaves the buyer process. */
export class AnthropicClient {
  constructor(private readonly cfg: LlmConfig) {}

  estimateCostUsd(inputTokens: number, outputTokens: number): number {
    return (inputTokens * this.cfg.priceInPerMTok + outputTokens * this.cfg.priceOutPerMTok) / 1_000_000;
  }

  async complete(system: string, user: string): Promise<LlmResult> {
    const res = await fetchJson('https://api.anthropic.com/v1/messages', Response, {
      call: 'anthropic.messages',
      method: 'POST',
      headers: { 'x-api-key': this.cfg.apiKey, 'anthropic-version': '2023-06-01' },
      body: { model: this.cfg.model, max_tokens: this.cfg.maxTokensPerCycle, system, messages: [{ role: 'user', content: user }] },
      timeoutMs: 30_000,
      retries: 1,
    });
    if (!res) throw new Error('empty LLM response');
    const text = res.content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('');
    return { text, costUsd: this.estimateCostUsd(res.usage.input_tokens, res.usage.output_tokens) };
  }
}
