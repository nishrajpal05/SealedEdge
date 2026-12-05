export interface Trade {
  action: 'BUY' | 'SELL';
  /** Tinybar moved (spent on BUY, received on SELL). */
  hbar: bigint;
  /** Asset units moved (received on BUY, sold on SELL). */
  units: bigint;
}

export interface Performance {
  returnPct: number;
  maxDrawdownPct: number;
  /** Largest position value as % of reference capital. */
  maxPositionPct: number;
  trades: number;
}

export interface PerformancePoint {
  returnPct: number;
  /** Current drawdown from the running peak, %. */
  drawdownPct: number;
  /** Current position value as % of reference capital. */
  positionPct: number;
}

/**
 * Mark-to-market state after each trade, reconstructed purely from executed trades (what the chain shows).
 * Inventory is valued at the price of the most recent trade. Reference capital is the seller's declared capital.
 */
export function performanceSeries(trades: Trade[], capitalHbar: number): PerformancePoint[] {
  const capital = capitalHbar * 1e8;
  let cash = 0;
  let units = 0;
  let peak = capital;
  const out: PerformancePoint[] = [];
  for (const t of trades) {
    const hbar = Number(t.hbar);
    const u = Number(t.units);
    if (u <= 0) continue;
    const price = hbar / u;
    if (t.action === 'BUY') {
      cash -= hbar;
      units += u;
    } else {
      cash += hbar;
      units -= u;
    }
    const position = units * price;
    const equity = capital + cash + position;
    peak = Math.max(peak, equity);
    out.push({ returnPct: ((equity - capital) / capital) * 100, drawdownPct: ((peak - equity) / peak) * 100, positionPct: (position / capital) * 100 });
  }
  return out;
}

export function performanceFromTrades(trades: Trade[], capitalHbar: number): Performance {
  const series = performanceSeries(trades, capitalHbar);
  return {
    returnPct: series[series.length - 1]?.returnPct ?? 0,
    maxDrawdownPct: Math.max(0, ...series.map((p) => p.drawdownPct)),
    maxPositionPct: Math.max(0, ...series.map((p) => p.positionPct)),
    trades: series.length,
  };
}
