/**
 * Runs a role's `tick` over and over: at once while it reports more work, after `intervalMs` when
 * it is idle, and with a growing pause after failures. The indexer and the relayer poll the chain
 * and their tables this way; scheduled work goes through the jobs table instead.
 */
import { setTimeout as delay } from 'node:timers/promises';

import type { Logger } from 'pino';

export interface PollerOptions {
  /** Returns true when there is more to do right away. */
  tick: () => Promise<boolean>;
  intervalMs: number;
  /** Longest pause after repeated failures. Defaults to 30 seconds. */
  maxBackoffMs?: number;
}

export class Poller {
  private readonly controller = new AbortController();
  private loop: Promise<void> | undefined;

  constructor(
    private readonly name: string,
    private readonly logger: Logger,
    private readonly options: PollerOptions,
  ) {}

  start(): void {
    if (this.loop !== undefined) throw new Error(`${this.name} is already running`);
    this.loop = this.run();
  }

  /** Stops after the tick in progress. */
  async stop(): Promise<void> {
    this.controller.abort();
    await this.loop;
  }

  private async run(): Promise<void> {
    const { intervalMs, maxBackoffMs = 30_000 } = this.options;
    let failures = 0;
    while (!this.controller.signal.aborted) {
      let more = false;
      try {
        more = await this.options.tick();
        failures = 0;
      } catch (error) {
        failures += 1;
        this.logger.error({ err: error, role: this.name, failures }, 'tick failed');
      }
      if (more) continue;
      const wait = failures === 0 ? intervalMs : Math.min(intervalMs * 2 ** failures, maxBackoffMs);
      try {
        await delay(wait, undefined, { signal: this.controller.signal });
      } catch {
        // Aborted: stopping.
      }
    }
  }
}
