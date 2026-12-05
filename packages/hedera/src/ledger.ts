import { TopicMessageSubmitTransaction, TransactionReceiptQuery, type Client, type TransactionReceipt } from '@hashgraph/sdk';
import {
  ExternalCallError,
  HcsMessage,
  canonicalize,
  withPolicy,
  type Stamped,
} from '@sealededge/core';
import type { MirrorClient, RawTopicMessage } from './mirror';

export interface Ledger {
 
  submit(topicId: string, msg: HcsMessage): Promise<Stamped<HcsMessage>>;
  messages(topicId: string, afterSeq?: number): Promise<{ messages: Stamped<HcsMessage>[]; rejected: number }>;
}

export function decodeMessages(raw: RawTopicMessage[]): { messages: Stamped<HcsMessage>[]; rejected: number } {
  const messages: Stamped<HcsMessage>[] = [];
  let rejected = 0;
  for (const m of raw) {
    const parsed = HcsMessage.safeParse(safeJson(Buffer.from(m.message, 'base64').toString('utf8')));
    if (parsed.success) {
      messages.push({ msg: parsed.data, consensusTimestamp: m.consensus_timestamp, sequenceNumber: m.sequence_number });
    } else rejected++;
  }
  return { messages, rejected };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export class HederaLedger implements Ledger {
  constructor(
    private readonly client: Client,
    private readonly mirror: MirrorClient,
  ) {}

  async submit(topicId: string, msg: HcsMessage): Promise<Stamped<HcsMessage>> {
    const payload = canonicalize(HcsMessage.parse(msg));
    const label = `hcs.submit(${topicId}, ${msg.t}#${("seq" in msg ? msg.seq : "sellerSeq" in msg ? msg.sellerSeq : 0)})`;
   
    const tx = new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(payload).freezeWith(this.client);
    const txId = tx.transactionId;
    if (!txId) throw new ExternalCallError(label, 'NO_TX_ID', 'frozen transaction has no id');

    const receipt = await withPolicy<TransactionReceipt>(
      label,
      async () => {
        try {
          const response = await tx.execute(this.client);
          return await response.getReceipt(this.client);
        } catch (err) {
          if (String((err as { status?: unknown }).status) === 'DUPLICATE_TRANSACTION') {
            return new TransactionReceiptQuery().setTransactionId(txId).execute(this.client);
          }
          throw err;
        }
      },
      { timeoutMs: 30_000, retries: 3, isRetryable: isTransient },
    );

    const seq = Number(receipt.topicSequenceNumber);
    if (!Number.isInteger(seq) || seq <= 0) throw new ExternalCallError(label, receipt.status.toString(), 'receipt has no topic sequence number');
    const onMirror = await this.mirror.awaitTopicMessage(topicId, seq);
    if (Buffer.from(onMirror.message, 'base64').toString('utf8') !== payload) {
      throw new ExternalCallError(label, 'MISMATCH', 'mirror node message differs from what was submitted');
    }
    return { msg, consensusTimestamp: onMirror.consensus_timestamp, sequenceNumber: seq };
  }

  async messages(topicId: string, afterSeq = 0) {
    return decodeMessages(await this.mirror.topicMessages(topicId, afterSeq));
  }
}

function isTransient(err: unknown): boolean {
  if (err instanceof ExternalCallError) return err.retryable;
  const status = String((err as { status?: unknown }).status ?? '');
  if (status) return ['BUSY', 'PLATFORM_TRANSACTION_NOT_CREATED', 'PLATFORM_NOT_ACTIVE', 'UNKNOWN'].includes(status);
  return /ECONNRESET|ETIMEDOUT|UNAVAILABLE|deadline|network/i.test(String((err as Error)?.message ?? ''));
}
