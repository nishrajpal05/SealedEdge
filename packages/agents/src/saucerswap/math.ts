const FEE_NUM = 997n; 
const FEE_DEN = 1000n;

export function quoteOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint): bigint {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
  const inWithFee = amountIn * FEE_NUM;
  return (inWithFee * reserveOut) / (reserveIn * FEE_DEN + inWithFee);
}

export function minOut(expected: bigint, slippageBps: number): bigint {
  return (expected * BigInt(10_000 - slippageBps)) / 10_000n;
}


export function impactBps(amountIn: bigint, reserveIn: bigint, reserveOut: bigint): number {
  if (amountIn <= 0n) return 0;
  const spotOut = (amountIn * reserveOut) / reserveIn;
  if (spotOut === 0n) return 10_000;
  const feeFreeOut = (amountIn * FEE_DEN * reserveOut) / (reserveIn * FEE_DEN + amountIn * FEE_DEN);
  return Number(((spotOut - feeFreeOut) * 10_000n) / spotOut);
}


export function priceHbarPerAsset(reserveHbar: bigint, reserveAsset: bigint, assetDecimals: number): number {
  if (reserveAsset === 0n) throw new Error('pool has zero asset reserve');
  const hbar = Number(reserveHbar) / 1e8;
  const asset = Number(reserveAsset) / 10 ** assetDecimals;
  return Number((hbar / asset).toFixed(8));
}
