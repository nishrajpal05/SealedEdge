import { JsonRpcProvider } from 'ethers';
import type { SellerListItem } from '@sealededge/core';
import { EnsReader, type SellerEnsView } from '@sealededge/ens';
import type { FallbackSeller } from './config';

export interface ResolvedSeller {
  name: string;
  topicId: string;
  accountId: string | null;
  assetTokenId: string | null;
  source: 'ens' | 'env-fallback';
  sealHash: string | null;
  records: Record<string, string>;
}

export interface SellerDirectory {
  list(): Promise<SellerListItem[]>;
  resolve(name: string): Promise<ResolvedSeller | null>;
}

interface Options {
  rpcUrl?: string;
  root: string;
  fromBlock: number;
  fallback: FallbackSeller[];
}

export function createSellerDirectory(opts: Options): SellerDirectory {
  const reader = opts.rpcUrl ? new EnsReader(new JsonRpcProvider(opts.rpcUrl), { fromBlock: opts.fromBlock }) : null;

  const fromEns = (v: SellerEnsView): ResolvedSeller | null =>
    v.parsed
      ? {
          name: v.name,
          topicId: v.parsed.topicId,
          accountId: v.parsed.agent.split(':')[2] ?? null,
          assetTokenId: opts.fallback.find((f) => f.name === v.name)?.assetTokenId ?? null,
          source: 'ens',
          sealHash: v.parsed.seal,
          records: v.raw,
        }
      : null;

  const fromFallback = (f: FallbackSeller): ResolvedSeller => ({
    name: f.name, topicId: f.topicId, accountId: f.accountId, assetTokenId: f.assetTokenId, source: 'env-fallback', sealHash: null, records: {},
  });

  return {
    async resolve(name) {
      const fb = opts.fallback.find((f) => f.name === name);
      if (reader) {
        try {
          const seller = fromEns(await reader.readSeller(name));
          if (seller) return seller;
        } catch {
          // Fall back to the configured seller when ENS is unavailable.
        }
      }
      return fb ? fromFallback(fb) : null;
    },
    async list() {
      let names: string[] = [];
      if (reader) {
        try {
          names = await reader.listSubnames(opts.root);
        } catch {
          names = [];
        }
      }
      const out = new Map<string, SellerListItem>();
      for (const name of names) {
        const s = await this.resolve(name);
        if (s) out.set(name, { name, topicId: s.topicId, source: s.source, sealHash: s.sealHash });
      }
      for (const f of opts.fallback) {
        if (!out.has(f.name)) out.set(f.name, { name: f.name, topicId: f.topicId, source: 'env-fallback', sealHash: null });
      }
      return [...out.values()];
    },
  };
}
