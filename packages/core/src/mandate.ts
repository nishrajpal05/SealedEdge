import { z } from 'zod';

/** The owner's limits for the buyer, read live from ENS records. */
export const Mandate = z.object({
  /** Max HBAR exposure held in any one strategy. */
  maxPerStrategy: z.number().nonnegative(),
  /** Stop and drop a seller whose drawdown exceeds this %. */
  maxDrawdownPct: z.number().min(0).max(100),
  paused: z.boolean(),
});
export type Mandate = z.infer<typeof Mandate>;

export interface MandateCheck {
  mandate: Mandate;
  /** HBAR currently held in this strategy. */
  currentExposureHbar: number;
  /** Drawdown observed for this strategy, %. */
  strategyDrawdownPct: number;
  /** HBAR the buyer wants to add. */
  requestedHbar: number;
  /** Kill switch (local, off-chain). */
  killed: boolean;
}

export type MandateVerdict = { allowedHbar: number; blockedBy: null } | { allowedHbar: 0; blockedBy: 'killed' | 'paused' | 'drawdown' | 'exposure-cap' };

/** Hard limits. This runs in code before every mirrored swap; the LLM can only choose within what it allows. */
export function enforceMandate(c: MandateCheck): MandateVerdict {
  if (c.killed) return { allowedHbar: 0, blockedBy: 'killed' };
  if (c.mandate.paused) return { allowedHbar: 0, blockedBy: 'paused' };
  if (c.strategyDrawdownPct > c.mandate.maxDrawdownPct) return { allowedHbar: 0, blockedBy: 'drawdown' };
  const room = c.mandate.maxPerStrategy - c.currentExposureHbar;
  if (room <= 0) return { allowedHbar: 0, blockedBy: 'exposure-cap' };
  return { allowedHbar: Math.min(room, Math.max(0, c.requestedHbar)), blockedBy: null };
}
