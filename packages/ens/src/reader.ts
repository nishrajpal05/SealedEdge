import { Contract, Interface, namehash, ZeroAddress, type Provider } from 'ethers';
import { ExternalCallError, withPolicy } from '@sealededge/core';
import { DEFAULT_NAME_WRAPPER, DEFAULT_REGISTRY, RECORD_KEYS } from './constants';
import { nameWrapperAbi, registryAbi, resolverAbi } from './abi';
import { directSubnames, dnsDecode } from './nodes';
import { decodeSellerRecords, type SellerRecordsInput } from './records';

export interface SellerEnsView {
  name: string;
  raw: Record<string, string>;
  parsed: SellerRecordsInput | null;
  parseError: string | null;
}

export interface EnsReaderOptions {
  registry?: string;
  nameWrapper?: string;

  fromBlock?: number;
  logChunk?: number;
}

const call = <T>(label: string, fn: () => Promise<T>) => withPolicy(label, fn, { timeoutMs: 15_000, retries: 2, isRetryable: () => true });

export class EnsReader {
  private readonly registry: Contract;
  private readonly wrapper: Contract;
  private readonly wrapperIface: Interface;

  constructor(
    private readonly provider: Provider,
    private readonly opts: EnsReaderOptions = {},
  ) {
    this.registry = new Contract(opts.registry ?? DEFAULT_REGISTRY, registryAbi, provider);
    this.wrapper = new Contract(opts.nameWrapper ?? DEFAULT_NAME_WRAPPER, nameWrapperAbi, provider);
    this.wrapperIface = new Interface(nameWrapperAbi);
  }

  async readSeller(name: string): Promise<SellerEnsView> {
    const node = namehash(name);
    const resolverAddr = (await call(`ens.resolver(${name})`, () => this.registry.getFunction('resolver')(node))) as string;
    if (resolverAddr === ZeroAddress) throw new ExternalCallError(`ens.readSeller(${name})`, 'NO_RESOLVER', 'name has no resolver');
    const resolver = new Contract(resolverAddr, resolverAbi, this.provider);
    const entries = await Promise.all(
      Object.values(RECORD_KEYS).map(async (key) => [key, (await call(`ens.text(${name},${key})`, () => resolver.getFunction('text')(node, key))) as string] as const),
    );
    const raw = Object.fromEntries(entries.filter(([, v]) => v !== ''));
    const decoded = decodeSellerRecords(raw);
    return { name, raw, parsed: decoded.ok ? decoded.value : null, parseError: decoded.ok ? null : decoded.error };
  }


  async listSubnames(root: string): Promise<string[]> {
    const latest = await call('ens.blockNumber', () => this.provider.getBlockNumber());
    const chunk = this.opts.logChunk ?? 40_000;
    const names: string[] = [];
    for (let from = this.opts.fromBlock ?? 0; from <= latest; from += chunk) {
      const logs = await call(`ens.getLogs(${from})`, () =>
        this.provider.getLogs({
          address: this.wrapper.target as string,
          topics: [this.wrapperIface.getEvent('NameWrapped')!.topicHash],
          fromBlock: from,
          toBlock: Math.min(latest, from + chunk - 1),
        }),
      );
      for (const log of logs) {
        const parsed = this.wrapperIface.parseLog(log);
        if (parsed) names.push(dnsDecode(Buffer.from(String(parsed.args.getValue('name')).slice(2), 'hex')));
      }
    }
    return directSubnames(root, names);
  }
}
