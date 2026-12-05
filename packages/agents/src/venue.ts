import type { Logger } from '@sealededge/core';
export interface PoolSample {
  reserveHbar: bigint; 
  reserveAsset: bigint; 

  price: number;
  at: number; 
}

export interface Position {
  hbarTinybar: bigint;
  assetUnits: bigint;
}

export interface SwapRequest {
  side: 'BUY' | 'SELL';

  amountIn: bigint;
}

export interface SwapResult {
  status: 'none' | 'executed' | 'skipped' | 'failed';
  txId?: string;
  amountIn?: bigint;
  amountOut?: bigint;
  note?: string;
}


export interface Venue {
  samplePool(): Promise<PoolSample>;
  position(): Promise<Position>;
  swap(req: SwapRequest): Promise<SwapResult>;
}

/** Pauses one swap direction after three consecutive failed submissions. */
export class CircuitBreakerVenue implements Venue {
  private readonly failures: Record<'BUY' | 'SELL', number> = { BUY: 0, SELL: 0 };
  private readonly paused = new Set<'BUY' | 'SELL'>();
  constructor(private readonly inner: Venue, private readonly log: Logger, private readonly threshold = 3) {}
  get trippedSides(): readonly ('BUY' | 'SELL')[] { return [...this.paused]; }
  samplePool() { return this.inner.samplePool(); }
  position() { return this.inner.position(); }
  async swap(req: SwapRequest): Promise<SwapResult> {
    if (this.paused.has(req.side)) return { status: 'skipped', note: `${req.side} circuit breaker is open` };
    const result = await this.inner.swap(req);
    if (result.status === 'failed') {
      this.failures[req.side]++;
      if (this.failures[req.side] >= this.threshold) {
        this.paused.add(req.side);
        this.log.warn('swap side paused after consecutive failures', { side: req.side, failures: this.failures[req.side], note: result.note });
      }
    } else this.failures[req.side] = 0;
    return result;
  }
}