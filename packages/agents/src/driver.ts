import type { Logger } from '@sealededge/core';
import { startLoop, type LoopHandle } from './loop';
import type { SwapResult, Venue } from './venue';

export interface DriverConfig {
  
  tradeHbar: number;
  
  waveSec: number;
  intervalSec: number;
  assetDecimals: number;
}

export type DriverSide = 'BUY' | 'SELL';

export function driverSide(elapsedSec: number, waveSec: number): DriverSide {
  return Math.floor(elapsedSec / waveSec) % 2 === 0 ? 'BUY' : 'SELL';
}


export async function runDriverCycle(venue: Venue, cfg: DriverConfig, elapsedSec: number): Promise<SwapResult & { side: DriverSide }> {
  const side = driverSide(elapsedSec, cfg.waveSec);
  const [pool, pos] = await Promise.all([venue.samplePool(), venue.position()]);
  if (side === 'BUY') {
    return { side, ...(await venue.swap({ side, amountIn: BigInt(Math.round(cfg.tradeHbar * 1e8)) })) };
  }
  const unitsForTradeHbar = BigInt(Math.floor((cfg.tradeHbar / pool.price) * 10 ** cfg.assetDecimals));
  const amountIn = pos.assetUnits < unitsForTradeHbar ? pos.assetUnits : unitsForTradeHbar;
  if (amountIn === 0n) return { side, status: 'skipped', note: 'driver holds no tokens to sell' };
  return { side, ...(await venue.swap({ side, amountIn })) };
}

export function startDriverLoop(venue: Venue, cfg: DriverConfig, log: Logger, onCycle?: (r: SwapResult & { side: DriverSide }) => void): LoopHandle {
  const startedAt = Date.now();
  return startLoop(
    'driver',
    cfg.intervalSec * 1000,
    () => runDriverCycle(venue, cfg, (Date.now() - startedAt) / 1000),
    log,
    (r) => { log.info('driver swap', { side: r.side, status: r.status, txId: r.txId, note: r.note }); onCycle?.(r); },
    (r) => r.status === 'failed' && /INSUFFICIENT_PAYER_BALANCE/i.test(r.note ?? ''),
  );
}
