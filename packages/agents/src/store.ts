import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CommitMessage, Decision, PostTradeMessage, Snapshot } from '@sealededge/core';
import { writeFileAtomically } from './atomicFile';

export interface PrivateRecord {
  seq: number;
  snapshot: Snapshot;
  decision: Decision;
  commit: CommitMessage;
  commitTs?: string;
  commitFailed?: boolean;
  posttrade?: PostTradeMessage;
  posttradeTs?: string;
}

interface State {
  samples: { price: number; at: number }[];
  records: Record<string, PrivateRecord>;
}

export interface SellerStore {
  nextSeq(): Promise<number>;
  setMinNextSeq?(seq: number): void;
  addSample(price: number, at: number): Promise<void>;
  recentPrices(n: number): Promise<number[]>;
  put(rec: PrivateRecord): Promise<void>;
  update(seq: number, patch: Partial<PrivateRecord>): Promise<void>;
  get(seq: number): Promise<PrivateRecord | undefined>;
  all(): Promise<PrivateRecord[]>;
  pendingPosttrades(): Promise<PrivateRecord[]>;
}

const MAX_SAMPLES = 500;

export class FileSellerStore implements SellerStore {
  private state: State | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private minNextSeq = 1;

  constructor(private readonly dir: string) {}

  setMinNextSeq(seq: number): void {
    if (Number.isInteger(seq) && seq > this.minNextSeq) this.minNextSeq = seq;
  }

  private get file() {
    return join(this.dir, 'state.json');
  }

  private async load(): Promise<State> {
    if (this.state) return this.state;
    try {
      this.state = JSON.parse(await readFile(this.file, 'utf8')) as State;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      this.state = { samples: [], records: {} };
    }
    return this.state;
  }

  private mutate<T>(fn: (s: State) => T): Promise<T> {
    const run = this.queue.then(async () => {
      const s = await this.load();
      const out = fn(s);
      await writeFileAtomically(this.file, JSON.stringify(s));
      return out;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async nextSeq() {
    const s = await this.load();
    const records = Object.values(s.records);
    const pending = records.filter((r) => !r.commitTs).map((r) => r.seq).sort((a, b) => a - b)[0];
    if (pending !== undefined && pending >= this.minNextSeq) return pending;
    const seqs = records.map((r) => r.seq);
    return Math.max(this.minNextSeq, (seqs.length ? Math.max(...seqs) : 0) + 1);
  }
  addSample(price: number, at: number) {
    return this.mutate((s) => {
      s.samples.push({ price, at });
      if (s.samples.length > MAX_SAMPLES) s.samples.splice(0, s.samples.length - MAX_SAMPLES);
    });
  }
  async recentPrices(n: number) {
    return (await this.load()).samples.slice(-n).map((x) => x.price);
  }
  put(rec: PrivateRecord) {
    return this.mutate((s) => void (s.records[rec.seq] = rec));
  }
  update(seq: number, patch: Partial<PrivateRecord>) {
    return this.mutate((s) => {
      const cur = s.records[seq];
      if (!cur) throw new Error(`store: no record for seq ${seq}`);
      s.records[seq] = { ...cur, ...patch };
    });
  }
  async get(seq: number) {
    return (await this.load()).records[seq];
  }
  async all() {
    return Object.values((await this.load()).records).sort((a, b) => a.seq - b.seq);
  }
  async pendingPosttrades() {
    return (await this.all()).filter((r) => r.posttrade && !r.posttradeTs);
  }
}
