import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { CommitMessage, Decision, PostTradeMessage, Snapshot } from '@sealededge/core';

export interface PrivateRecord {
  seq: number;
  snapshot: Snapshot;
  decision: Decision;
  commit: CommitMessage;
  commitTs?: string;
  posttrade?: PostTradeMessage;
  posttradeTs?: string;
}

interface State {
  samples: { price: number; at: number }[];
  records: Record<string, PrivateRecord>;
}

export interface SellerStore {
  nextSeq(): Promise<number>;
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

  constructor(private readonly dir: string) {}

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
      await mkdir(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, JSON.stringify(s));
      await rename(tmp, this.file);
      return out;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async nextSeq() {
    const s = await this.load();
    const seqs = Object.keys(s.records).map(Number);
    return (seqs.length ? Math.max(...seqs) : 0) + 1;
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
