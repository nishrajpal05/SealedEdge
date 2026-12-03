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
