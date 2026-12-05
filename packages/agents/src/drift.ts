import type { Decision, Snapshot, StrategySpec } from '@sealededge/core';
import type { Strategy } from '@sealededge/strategies';

/**
 * TEST MODE ONLY ("drift"). Makes a seller deliberately breach its declared band so the buyer's drop
 * logic can be exercised for real: BUY sizes are multiplied and the position cap is ignored.
 * The committed decisions then do NOT follow the sealed spec, which replay after reveal will expose.
 */
export function withDrift(inner: Strategy, multiplier: number): Strategy {
  return {
    type: inner.type,
    lookback: (spec) => inner.lookback(spec),
    decide(snapshot: Snapshot, spec: StrategySpec): Decision {
      const base = inner.decide(snapshot, spec);
      const wantsBuy = base.action === 'BUY' || base.reason === 'buy-blocked-position-cap';
      if (!wantsBuy) return base;
      const size = BigInt(Math.round(spec.sizing.hbarPerTrade * 1e8 * multiplier));
      if (BigInt(snapshot.position.hbarTinybar) < size) return base;
      return { ...base, action: 'BUY', sizeIn: size.toString(), inAsset: 'HBAR', reason: 'drift-test-buy' };
    },
  };
}
