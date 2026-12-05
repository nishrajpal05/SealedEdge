import { describe, expect, it } from 'vitest';
import { defaultMomentumSpec, getStrategy } from '@sealededge/strategies';
import { withDrift } from './drift';

const spec = defaultMomentumSpec({ poolContractId: '0.0.1', whbarTokenId: '0.0.2', assetTokenId: '0.0.3', assetSymbol: 'USDC', assetDecimals: 6 });
const snapshot = {
  v: 1 as const, sellerId: 's', seq: 1, asOf: 1, assetTokenId: '0.0.3', pool: { reserveHbar: '1', reserveAsset: '1' },
  prices: [1, 1, 1, 1, 1, 1.01, 1.03, 1.06], position: { hbarTinybar: '10000000000', assetUnits: '14000000' },
};

describe('withDrift', () => {
  it('buys past the declared position cap with a multiplied size', () => {
    expect(getStrategy('momentum').decide(snapshot, spec).reason).toBe('buy-blocked-position-cap');
    const d = withDrift(getStrategy('momentum'), 3).decide(snapshot, spec);
    expect(d).toMatchObject({ action: 'BUY', sizeIn: '1500000000', reason: 'drift-test-buy' });
  });
});
