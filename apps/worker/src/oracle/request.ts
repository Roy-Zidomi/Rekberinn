/**
 * Polite requests to a courier provider: a rate limiter shared by every check of one process, and
 * retries with exponential backoff for answers that may well succeed a moment later.
 */
import { setTimeout as delay } from 'node:timers/promises';

export type Sleep = (ms: number) => Promise<void>;

const defaultSleep: Sleep = async (ms) => {
  await delay(ms);
};

/** Spaces calls at least `minIntervalMs` apart, in the order they asked. */
export class RateLimiter {
  private nextAt = 0;

  constructor(
    private readonly minIntervalMs: number,
    private readonly sleep: Sleep = defaultSleep,
    private readonly now: () => number = Date.now,
  ) {}

  /** Resolves when the caller may send its request. */
  async wait(): Promise<void> {
    const now = this.now();
    const at = Math.max(now, this.nextAt);
    this.nextAt = at + this.minIntervalMs;
    if (at > now) await this.sleep(at - now);
  }
}

/** A failure another attempt may not hit, with the wait the provider asked for, if it did. */
export class RetryableError extends Error {
  override name = 'RetryableError';

  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface RetryOptions {
  /** Tries in all, the first included. */
  attempts: number;
  /** Wait after the first failure; it doubles after each further one. */
  baseDelayMs: number;
  maxDelayMs: number;
  sleep?: Sleep;
}

/**
 * Runs `attempt` until it succeeds, throws something other than a `RetryableError`, or has used
 * every try; the last error is then thrown as it was. Waits at least as long as the provider's
 * `Retry-After` asked.
 */
export async function withRetry<T>(
  attempt: (tryNumber: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  for (let tryNumber = 1; ; tryNumber += 1) {
    try {
      return await attempt(tryNumber);
    } catch (error) {
      if (!(error instanceof RetryableError) || tryNumber >= options.attempts) throw error;
      const backoff = Math.min(options.baseDelayMs * 2 ** (tryNumber - 1), options.maxDelayMs);
      await sleep(Math.max(backoff, error.retryAfterMs ?? 0));
    }
  }
}

/** `Retry-After` in milliseconds, from seconds or an HTTP date; undefined when absent or odd. */
export function retryAfterMs(header: string | null, now: number = Date.now()): number | undefined {
  if (header === null || header.trim() === '') return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}
