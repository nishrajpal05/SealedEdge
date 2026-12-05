import { JsonRpcProvider } from 'ethers';
import type { SellerListItem } from '@sealededge/core';
import { EnsReader, type SellerEnsView } from '@sealededge/ens';
import type { FallbackSeller } from './config';

export interface ResolvedSeller {
  name: string;
  topicId: string;
  accountId: string | null;
  assetTokenId: string | null;
  capitalHbar: number;
  band: { maxDrawdownPct: number; maxPositionPct: number };
  endpoint: string | null;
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
  /** Asset token of the traded pair (from the spec); ENS records do not carry it. */
  assetTokenId?: string;
}

export function createSellerDirectory(opts: Options): SellerDirectory {
  const reader = opts.rpcUrl ? new EnsReader(new JsonRpcProvider(opts.rpcUrl), { fromBlock: opts.fromBlock }) : null;

  const fromEns = (v: SellerEnsView): ResolvedSeller | null =>
    v.parsed
      ? {
          name: v.name,
          topicId: v.parsed.topicId,
          accountId: v.parsed.agent.split(':')[2] ?? null,
          assetTokenId: v.parsed.capabilities.assetTokenId,
          capitalHbar: v.parsed.capabilities.capitalHbar,
          band: v.parsed.band,
          endpoint: v.parsed.endpoint,
          source: 'ens',
          sealHash: v.parsed.seal,
          records: v.raw,
        }
      : null;

  const fromFallback = (f: FallbackSeller): ResolvedSeller => ({
    name: f.name, topicId: f.topicId, accountId: f.accountId, assetTokenId: f.assetTokenId, capitalHbar: f.capitalHbar ?? 20,
    band: f.band ?? { maxDrawdownPct: 20, maxPositionPct: 75 }, endpoint: f.endpoint ?? null, source: 'env-fallback', sealHash: null, records: {},
  });

  return {
    async resolve(name) {
      const fb = opts.fallback.find((f) => f.name === name);
      if (reader) {
        try {
          const seller = fromEns(await reader.readSeller(name));
          if (seller) return seller;
        } catch {
          /* ENS unreachable or name not set up: fall through to the labelled fallback */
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
        if (!out.has(f.name)) {
          const s = await this.resolve(f.name);
          if (s) out.set(f.name, { name: f.name, topicId: s.topicId, source: s.source, sealHash: s.sealHash });
        }
      }
      return [...out.values()];
    },
  };
}
