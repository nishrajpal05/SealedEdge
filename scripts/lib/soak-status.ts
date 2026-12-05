import { SoakStatus, type SoakStatus as SoakStatusData } from '@sealededge/core';
import { writeFileAtomically } from '@sealededge/agents';

export class SoakStatusPublisher {
  private value: SoakStatusData = SoakStatus.parse({
    state: 'idle', startedAt: null, updatedAt: Date.now(), durationMinutes: null, expectedCycles: null,
    completedCycles: 0, driverCycles: 0, driverTrades: 0, latestCycle: null, events: [], checks: [], error: null,
  });
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly path = 'logs/soak-status.json') {}

  update(
    patch: Partial<Omit<SoakStatusData, 'updatedAt' | 'events'>>,
    event?: { level: 'info' | 'pass' | 'fail'; message: string },
  ): Promise<void> {
    const boundedPatch: Partial<SoakStatusData> = {
      ...patch,
      ...(patch.error !== undefined ? { error: patch.error?.slice(0, 240) ?? null } : {}),
      ...(patch.checks !== undefined
        ? { checks: patch.checks.map((check) => ({ ...check, name: check.name.slice(0, 120), detail: check.detail.slice(0, 240) })) }
        : {}),
    };
    const events = event
      ? [...this.value.events, { at: Date.now(), level: event.level, message: event.message.slice(0, 240) }].slice(-16)
      : this.value.events;
    this.value = SoakStatus.parse({ ...this.value, ...boundedPatch, updatedAt: Date.now(), events });
    const body = `${JSON.stringify(this.value, null, 2)}\n`;
    const write = this.queue.then(() => writeFileAtomically(this.path, body));
    this.queue = write.catch(() => undefined);
    return write;
  }
}
