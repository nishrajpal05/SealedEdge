const TS = /^(\d+)\.(\d{1,9})$/;


export function tsToNanos(ts: string): bigint {
  const m = TS.exec(ts);
  if (!m) throw new Error(`invalid consensus timestamp: ${ts}`);
  return BigInt(m[1]!) * 1_000_000_000n + BigInt(m[2]!.padEnd(9, '0'));
}

export function compareTs(a: string, b: string): -1 | 0 | 1 {
  const x = tsToNanos(a);
  const y = tsToNanos(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function tsToMs(ts: string): number {
  return Number(tsToNanos(ts) / 1_000_000n);
}
