import { getRecords, getResolver } from '@ensdomains/ensjs/public';
import { getNameRegistries, getOwner } from '@ensdomains/ensjs/public/v2';
import { labelRegisteredEventSnippet } from '@ensdomains/ensjs-abi/v2/userRegistry';
import { ExternalCallError, withPolicy } from '@sealededge/core';
import { ZeroAddress, type Provider } from 'ethers';
import { createPublicClient, http, parseEventLogs } from 'viem';
import { getLogs } from 'viem/actions';
import type { EnsPublicClient } from './v2-client';
import { ENS_SEPOLIA_CHAIN, createEnsClients } from './v2-client';
import { RECORD_KEYS, SEPOLIA_CHAIN_ID } from './constants';
import { decodeSellerRecords, type SellerRecordsInput } from './records';

export interface SellerEnsView {
  name: string;
  raw: Record<string, string>;
  parsed: SellerRecordsInput | null;
  parseError: string | null;
}

export interface EnsReaderOptions {
  /** Retained for compatibility; ENSv2 discovers the relevant registry through the Universal Helper. */
  registry?: string;
  /** Retained for compatibility; ENSv2 does not use the ENSv1 NameWrapper. */
  nameWrapper?: string;
  fromBlock?: number;
  logChunk?: number;
  /** Optional RPC URL used specifically for eth_getLogs when the primary RPC restricts block ranges. */
  logsRpcUrl?: string;
}

const SEPOLIA_LOGS_FALLBACK_RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const isLogRangeError = (err: unknown): boolean =>
  /block range|maximum block range|ranges over|limited to \d+ - \d+ blocks/i.test(String((err as Error)?.message ?? err));

function extractHeadBlock(err: unknown): bigint | null {
  const m = /head\s+(\d+)/i.exec(String((err as Error)?.message ?? err));
  return m ? BigInt(m[1]!) : null;
}

const POLICY = { timeoutMs: 20_000, retries: 2, isRetryable: (err: unknown) => !isLogRangeError(err) && extractHeadBlock(err) === null };
const read = <T>(label: string, fn: () => Promise<T>) => withPolicy(label, fn, POLICY);

export class EnsReader {
  private clientsPromise?: Promise<{ publicClient: EnsPublicClient }>;
  private logsClientPromise?: Promise<EnsPublicClient | null>;

  constructor(
    private readonly provider: Provider,
    private readonly opts: EnsReaderOptions = {},
  ) {}

  private async client(): Promise<EnsPublicClient> {
    if (!this.clientsPromise) {
      this.clientsPromise = createEnsClients(this.provider).then(({ publicClient }) => ({ publicClient }));
    }
    return (await this.clientsPromise).publicClient;
  }

  private async fallbackLogsClient(primary: EnsPublicClient): Promise<EnsPublicClient | null> {
    if (!this.logsClientPromise) {
      this.logsClientPromise = (async () => {
        const url = this.opts.logsRpcUrl ?? ((await primary.getChainId().catch(() => 0)) === Number(SEPOLIA_CHAIN_ID) ? SEPOLIA_LOGS_FALLBACK_RPC : null);
        if (!url) return null;
        return createPublicClient({ chain: ENS_SEPOLIA_CHAIN, transport: http(url) }) as unknown as EnsPublicClient;
      })();
    }
    return this.logsClientPromise;
  }

  async readTexts(name: string, keys: string[]): Promise<Record<string, string>> {
    const client = await this.client();
    const resolver = await read(`ens.v2.resolver(${name})`, () => getResolver(client, { name }));
    if (!resolver) throw new ExternalCallError(`ens.readTexts(${name})`, 'NO_RESOLVER', 'name has no ENSv2 resolver');
    const result = await read(`ens.v2.texts(${name})`, () => getRecords(client, { name, texts: keys, contentHash: false, abi: false }));
    return Object.fromEntries(result.texts.filter(({ value }) => Boolean(value)).map(({ key, value }) => [key, value]));
  }
  async readSeller(name: string): Promise<SellerEnsView> {
    const client = await this.client();
    const resolver = await read(`ens.v2.resolver(${name})`, () => getResolver(client, { name }));
    if (!resolver) throw new ExternalCallError(`ens.readSeller(${name})`, 'NO_RESOLVER', 'name has no ENSv2 resolver');
    const keys = Object.values(RECORD_KEYS);
    const records = await read(`ens.v2.records(${name})`, () => getRecords(client, {
      name,
      texts: keys,
      contentHash: false,
      abi: false,
    }));
    const raw = Object.fromEntries(records.texts.filter(({ value }) => value !== '').map(({ key, value }) => [key, value]));
    const decoded = decodeSellerRecords(raw);
    return { name, raw, parsed: decoded.ok ? decoded.value : null, parseError: decoded.ok ? null : decoded.error };
  }

  async listSubnames(root: string): Promise<string[]> {
    const client = await this.client();
    const registries = await read(`ens.v2.registries(${root})`, () => getNameRegistries(client, { name: root }));
    const registryAddress = registries[0];
    if (!registryAddress || registryAddress === ZeroAddress) return [];
    const latest = await read('ens.v2.blockNumber', () => client.getBlockNumber());
    const chunk = BigInt(this.opts.logChunk ?? 40_000);
    const fromStart = BigInt(this.opts.fromBlock ?? 0);
    const labels = new Set<string>();
    let logsClient = client;
    let maxHead = latest > 2n && fromStart <= latest - 2n ? latest - 2n : latest;
    for (let from = fromStart; from <= maxHead; from += chunk) {
      const to = maxHead < from + chunk - 1n ? maxHead : from + chunk - 1n;
      const fetchChunk = async (c: EnsPublicClient, end: bigint) => {
        try {
          return await read(`ens.v2.subnames(${root},${from})`, () =>
            getLogs(c, { address: registryAddress, events: labelRegisteredEventSnippet, fromBlock: from, toBlock: end }),
          );
        } catch (err) {
          const lagHead = extractHeadBlock(err);
          if (lagHead !== null && lagHead < end && from <= lagHead) {
            maxHead = lagHead > 1n && from <= lagHead - 1n ? lagHead - 1n : lagHead;
            return read(`ens.v2.subnames(${root},${from})`, () =>
              getLogs(c, { address: registryAddress, events: labelRegisteredEventSnippet, fromBlock: from, toBlock: maxHead }),
            );
          }
          throw err;
        }
      };
      let logs;
      try {
        logs = await fetchChunk(logsClient, to);
      } catch (err) {
        if (!isLogRangeError(err) || logsClient !== client) throw err;
        const alt = await this.fallbackLogsClient(client);
        if (!alt) throw err;
        logsClient = alt;
        const fbLatest = await read('ens.v2.fallbackBlockNumber', () => logsClient.getBlockNumber());
        maxHead = fbLatest > 2n && from <= fbLatest - 2n ? fbLatest - 2n : fbLatest;
        const clampedTo = maxHead < from + chunk - 1n ? maxHead : from + chunk - 1n;
        if (from > clampedTo) break;
        logs = await fetchChunk(logsClient, clampedTo);
      }
      const entries = parseEventLogs({ abi: labelRegisteredEventSnippet, logs, strict: true });
      for (const entry of entries) {
        if (entry.eventName === 'LabelRegistered' && entry.args.label) labels.add(entry.args.label);
      }
    }
    const names = await Promise.all([...labels].map(async (label) => {
      const name = `${label}.${root}`;
      const owner = await read(`ens.v2.owner(${name})`, () => getOwner(client, { name }));
      return owner !== ZeroAddress ? name.toLowerCase() : null;
    }));
    return names.filter((name): name is string => name !== null).sort();
  }
}
