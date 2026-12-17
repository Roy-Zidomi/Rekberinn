import { describe, expect, it } from 'vitest';

import { RateLimiter, retryAfterMs, RetryableError, withRetry } from './request.js';

/** A clock that only moves when the code under test sleeps. */
function fakeTime() {
  let now = 1_000_000;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleeps,
    sleep: (ms: number) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    pass(ms: number) {
      now += ms;
    },
  };
}

describe('RateLimiter', () => {
  it('lets the first call through and spaces the next ones in order', async () => {
    const time = fakeTime();
    const limiter = new RateLimiter(500, time.sleep, time.now);
    await Promise.all([limiter.wait(), limiter.wait(), limiter.wait()]);
    expect(time.sleeps).toEqual([500, 500]);
  });

  it('does not wait once the interval has passed', async () => {
    const time = fakeTime();
    const limiter = new RateLimiter(500, time.sleep, time.now);
    await limiter.wait();
    time.pass(700);
    await limiter.wait();
    expect(time.sleeps).toEqual([]);
  });
});

describe('withRetry', () => {
  it('retries a retryable failure with a doubling, capped backoff', async () => {
    const time = fakeTime();
    let calls = 0;
    const result = await withRetry(
      () => {
        calls += 1;
        if (calls < 4) throw new RetryableError('HTTP 503');
        return Promise.resolve('ok');
      },
      { attempts: 4, baseDelayMs: 1_000, maxDelayMs: 3_000, sleep: time.sleep },
    );
    expect(result).toBe('ok');
    expect(time.sleeps).toEqual([1_000, 2_000, 3_000]);
  });

  it('waits as long as Retry-After asks when that is longer', async () => {
    const time = fakeTime();
    let calls = 0;
    await withRetry(
      () => {
        calls += 1;
        if (calls === 1) throw new RetryableError('HTTP 429', 5_000);
        return Promise.resolve(calls);
      },
      { attempts: 2, baseDelayMs: 1_000, maxDelayMs: 8_000, sleep: time.sleep },
    );
    expect(time.sleeps).toEqual([5_000]);
  });

  it('throws the last error once every try is used', async () => {
    const time = fakeTime();
    let calls = 0;
    await expect(
      withRetry(
        () => {
          calls += 1;
          throw new RetryableError(`failure ${String(calls)}`);
        },
        { attempts: 3, baseDelayMs: 10, maxDelayMs: 100, sleep: time.sleep },
      ),
    ).rejects.toThrow('failure 3');
    expect(calls).toBe(3);
  });

  it('does not retry other errors', async () => {
    const time = fakeTime();
    let calls = 0;
    await expect(
      withRetry(
        () => {
          calls += 1;
          throw new Error('bad request');
        },
        { attempts: 3, baseDelayMs: 10, maxDelayMs: 100, sleep: time.sleep },
      ),
    ).rejects.toThrow('bad request');
    expect(calls).toBe(1);
  });
});

describe('retryAfterMs', () => {
  const now = Date.parse('2026-12-17T10:00:00Z');

  it('reads seconds and HTTP dates', () => {
    expect(retryAfterMs('5', now)).toBe(5_000);
    expect(retryAfterMs('Thu, 17 Dec 2026 10:00:30 GMT', now)).toBe(30_000);
    expect(retryAfterMs('Thu, 17 Dec 2026 09:00:00 GMT', now)).toBe(0);
  });

  it('ignores a missing or odd header', () => {
    expect(retryAfterMs(null, now)).toBeUndefined();
    expect(retryAfterMs('  ', now)).toBeUndefined();
    expect(retryAfterMs('soon', now)).toBeUndefined();
  });
});
