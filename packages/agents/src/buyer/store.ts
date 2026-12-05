import { readFile } from 'node:fs/promises';
import { writeFileAtomically } from '../atomicFile';

export interface BuyerState {
  dropped: Record<string, string>;
  lastSeenSeq: Record<string, number>;
  /** Asset units held on behalf of each seller's strategy, as integer strings. */
  holdings: Record<string, string>;
  killed: boolean;
  lastPaused: boolean;
  llmSpendUsd: number;
  decisionSeq: number;
  /** Recent decisions for the console (the HCS log is the source of truth). */
  recent: { seq: number; seller: string; action: string; reason: string; ts: number }[];
}

const EMPTY: BuyerState = { dropped: {}, lastSeenSeq: {}, holdings: {}, killed: false, lastPaused: false, llmSpendUsd: 0, decisionSeq: 0, recent: [] };

export class BuyerStore {
  private state: BuyerState | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly file: string) {}

  async get(): Promise<BuyerState> {
    if (this.state) return this.state;
    try {
      this.state = { ...EMPTY, ...(JSON.parse(await readFile(this.file, 'utf8')) as Partial<BuyerState>) };
    } catch {
      this.state = structuredClone(EMPTY);
    }
    return this.state;
  }

  /** Last known cumulative LLM spend (sync read for the spend cap check). */
  snapshotSpend(): number {
    return this.state?.llmSpendUsd ?? 0;
  }

  update(fn: (s: BuyerState) => void): Promise<void> {
    const run = this.queue.then(async () => {
      const s = await this.get();
      fn(s);
      await writeFileAtomically(this.file, JSON.stringify(s));
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
