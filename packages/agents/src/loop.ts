import type { Logger } from '@sealededge/core';

export interface LoopHandle {
  stop(): Promise<void>;
}


export function startLoop<T>(name: string, intervalMs: number, fn: () => Promise<T>, log: Logger, onResult?: (r: T) => void, shouldStop?: (r: T) => boolean): LoopHandle {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<void> = Promise.resolve();

  const tick = () => {
    const started = Date.now();
    current = fn()
      .then((r) => { onResult?.(r); if (shouldStop?.(r)) { stopped = true; log.warn(`${name} loop stopped by cycle safety condition`); } })
      .catch((err) => log.error(`${name} cycle failed`, { error: String((err as Error).message) }))
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, Math.max(1_000, intervalMs - (Date.now() - started)));
      });
  };
  tick();
  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      await current;
    },
  };
}
