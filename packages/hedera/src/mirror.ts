import { z } from 'zod';
import { ExternalCallError, fetchJson, withPolicy, type PolicyOptions } from '@sealededge/core';

const RawTopicMessage = z.object({
  consensus_timestamp: z.string(),
  message: z.string(),
  sequence_number: z.number(),
  topic_id: z.string(),
});
export type RawTopicMessage = z.infer<typeof RawTopicMessage>;

const TopicMessagesPage = z.object({
  messages: z.array(RawTopicMessage),
  links: z.object({ next: z.string().nullable().optional() }).optional(),
});

const MirrorTransfer = z.object({ account: z.string(), amount: z.number() });
const MirrorTokenTransfer = z.object({ token_id: z.string(), account: z.string(), amount: z.number() });
export const MirrorTx = z.object({
  consensus_timestamp: z.string(),
  result: z.string(),
  transaction_id: z.string(),
  memo_base64: z.string().optional(),
  nonce: z.number().optional(),
  name: z.string().optional(),
  charged_tx_fee: z.number().optional(),
  transfers: z.array(MirrorTransfer).default([]),
  token_transfers: z.array(MirrorTokenTransfer).default([]),
});
export type MirrorTx = z.infer<typeof MirrorTx>;
const TransactionsResponse = z.object({ transactions: z.array(MirrorTx) });

const AccountResponse = z.object({
  account: z.string(),
  balance: z.object({
    balance: z.number(),
    tokens: z.array(z.object({ token_id: z.string(), balance: z.number() })).default([]),
  }),
});
export type MirrorAccount = z.infer<typeof AccountResponse>;

const ContractCallResponse = z.object({ result: z.string() });
const ContractResponse = z.object({ contract_id: z.string(), evm_address: z.string().optional(), deleted: z.boolean().optional() });

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class MirrorClient {
  constructor(
    readonly baseUrl: string,
    private readonly policy: PolicyOptions = {},
  ) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}${path}`;
  }

  /** All messages with sequence number greater than `afterSeq`, in order, following pagination links. */
  async topicMessages(topicId: string, afterSeq = 0): Promise<RawTopicMessage[]> {
    const out: RawTopicMessage[] = [];
    const seqFilter = afterSeq > 0 ? `&sequencenumber=gt:${afterSeq}` : '';
    let next: string | null = `/api/v1/topics/${topicId}/messages?limit=100&order=asc${seqFilter}`;
    for (let page = 0; next && page < 500; page++) {
      const res: z.infer<typeof TopicMessagesPage> | null = await fetchJson(this.url(next), TopicMessagesPage, {
        call: `mirror.topicMessages(${topicId})`,
        ...this.policy,
      });
      if (!res) break;
      out.push(...res.messages);
      next = res.links?.next ?? null;
    }
    return out;
  }

  topicMessage(topicId: string, seq: number): Promise<RawTopicMessage | null> {
    return fetchJson(this.url(`/api/v1/topics/${topicId}/messages/${seq}`), RawTopicMessage, {
      call: `mirror.topicMessage(${topicId}#${seq})`,
      nullOn: [404],
      ...this.policy,
    });
  }

  /** Poll until the mirror node has the message, or throw a specific timeout error. */
  async awaitTopicMessage(topicId: string, seq: number, timeoutMs = 45_000): Promise<RawTopicMessage> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const msg = await this.topicMessage(topicId, seq);
      if (msg) return msg;
      if (Date.now() > deadline) {
        throw new ExternalCallError(`mirror.awaitTopicMessage(${topicId}#${seq})`, 'TIMEOUT', `mirror node did not return consensus after ${timeoutMs}ms`, true);
      }
      await sleep(1_000);
    }
  }

  /** `txId` in SDK form ("0.0.1@1700000000.123456789") or mirror form. */
  async transaction(txId: string): Promise<MirrorTx[] | null> {
    if (!isValidTxId(txId)) throw new ExternalCallError(`mirror.transaction(${txId})`, 'INVALID_TX_ID', 'invalid Hedera transaction id');
    const res = await fetchJson(this.url(`/api/v1/transactions/${toMirrorTxId(txId)}`), TransactionsResponse, {
      call: `mirror.transaction(${txId})`,
      nullOn: [404],
      ...this.policy,
    });
    return res && res.transactions.length ? res.transactions : null;
  }

  async awaitTransaction(txId: string, timeoutMs = 45_000): Promise<MirrorTx[]> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const txs = await this.transaction(txId);
      if (txs) return txs;
      if (Date.now() > deadline) {
        throw new ExternalCallError(`mirror.awaitTransaction(${txId})`, 'TIMEOUT', `transaction not visible after ${timeoutMs}ms`, true);
      }
      await sleep(1_000);
    }
  }

  async account(id: string): Promise<MirrorAccount> {
    const res = await fetchJson(this.url(`/api/v1/accounts/${id}`), AccountResponse, { call: `mirror.account(${id})`, ...this.policy });
    if (!res) throw new ExternalCallError(`mirror.account(${id})`, 404, 'account not found');
    return res;
  }

  async contractExists(id: string): Promise<boolean> {
    const res = await fetchJson(this.url(`/api/v1/contracts/${id}`), ContractResponse, {
      call: `mirror.contract(${id})`,
      nullOn: [404],
      ...this.policy,
    });
    return res !== null && res.deleted !== true;
  }

  /** Read-only EVM call (`eth_call` equivalent). `to` is a 0x EVM address; returns the 0x result. */
  async contractCall(to: string, data: string): Promise<string> {
    const res = await fetchJson(this.url('/api/v1/contracts/call'), ContractCallResponse, {
      call: `mirror.contractCall(${to})`,
      method: 'POST',
      body: { block: 'latest', data, to, estimate: false },
      ...this.policy,
    });
    if (!res) throw new ExternalCallError(`mirror.contractCall(${to})`, 404, 'no response');
    return res.result;
  }
}

/** True if `txId` matches SDK (`0.0.1@1700000000.123456789`) or mirror (`0.0.1-1700000000-123456789`) format. */
export function isValidTxId(txId: string): boolean {
  return /^\d+\.\d+\.\d+(@\d+\.\d+|-\d+-\d+)$/.test(txId);
}

/** "0.0.100@1700000000.123456789" -> "0.0.100-1700000000-123456789". Idempotent on mirror form. */
export function toMirrorTxId(txId: string): string {
  const m = /^(\d+\.\d+\.\d+)@(\d+)\.(\d+)$/.exec(txId);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : txId;
}

export { withPolicy };
