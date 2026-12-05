import { canonicalize, type HcsMessage, type Stamped } from '@sealededge/core';
import { MirrorClient, type Ledger, type MirrorTx, type RawTopicMessage } from '@sealededge/hedera';
import type { PoolSample, Position, SwapRequest, SwapResult, Venue } from '../venue';

export const SELLER_ACCOUNT = '0.0.100';
export const ASSET = '0.0.555';
const FEE = 50_000n;

/** In-memory HCS topic + swap venue with one shared clock. TEST SUPPORT ONLY: never used outside tests. */
let instances = 0;

export class FakeChain {
  /** Distinct per instance: transaction facts are cached by tx id for the process lifetime. */
  clock = 1_800_000_000 + 1_000_000 * ++instances;
  topic: RawTopicMessage[] = [];
  txs = new Map<string, MirrorTx[]>();
  units = 0n;
  hbar = 100_000_000_000n;
  private i = 0;
  constructor(private readonly prices: number[]) {}

  private tick(): string {
    return `${this.clock++}.000000001`;
  }

  readonly ledger: Ledger = {
    submit: async (_topic, msg: HcsMessage): Promise<Stamped<HcsMessage>> => {
      const consensusTimestamp = this.tick();
      this.topic.push({ consensus_timestamp: consensusTimestamp, message: Buffer.from(canonicalize(msg)).toString('base64'), sequence_number: this.topic.length + 1, topic_id: '0.0.9' });
      return { msg, consensusTimestamp, sequenceNumber: this.topic.length };
    },
    messages: async () => ({ messages: [], rejected: 0 }),
  };

  readonly venue: Venue = {
    samplePool: async (): Promise<PoolSample> => ({ reserveHbar: 1_000_000_000_000n, reserveAsset: 1_000_000_000n, price: this.prices[Math.min(this.i++, this.prices.length - 1)]!, at: this.clock * 1000 }),
    position: async (): Promise<Position> => ({ hbarTinybar: this.hbar, assetUnits: this.units }),
    swap: async (req: SwapRequest): Promise<SwapResult> => {
      const txId = `${SELLER_ACCOUNT}@${this.clock}.5`;
      const buy = req.side === 'BUY';
      const out = buy ? req.amountIn / 100n : req.amountIn * 100n;
      if (buy) [this.hbar, this.units] = [this.hbar - req.amountIn - FEE, this.units + out];
      else [this.hbar, this.units] = [this.hbar + out - FEE, this.units - req.amountIn];
      const rec: MirrorTx = {
        consensus_timestamp: this.tick(), result: 'SUCCESS', transaction_id: `${SELLER_ACCOUNT}-${this.clock}-5`, nonce: 0, charged_tx_fee: Number(FEE),
        transfers: [{ account: SELLER_ACCOUNT, amount: Number(buy ? -(req.amountIn + FEE) : out - FEE) }],
        token_transfers: [{ token_id: ASSET, account: SELLER_ACCOUNT, amount: Number(buy ? out : -req.amountIn) }],
      };
      this.txs.set(txId, [rec]);
      return { status: 'executed', txId, amountIn: req.amountIn, amountOut: out };
    },
  };

  readonly mirror = (): MirrorClient => {
    const { topic, txs } = this;
    return Object.assign(new MirrorClient('http://fake'), {
      topicMessages: async (_t: string, after = 0) => topic.filter((m) => m.sequence_number > after),
      transaction: async (txId: string) => txs.get(txId) ?? null,
    });
  };
}
