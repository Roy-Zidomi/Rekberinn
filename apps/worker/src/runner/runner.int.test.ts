import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { createDb, enqueueJob, sql, type Db, type JsonObject } from '@rekberin/db';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';

import { waitFor } from '../testing/wait.js';
import {
  claimJob,
  completeJob,
  killJob,
  reclaimStuckJobs,
  retryJob,
  STUCK_JOB_SECONDS,
} from './queue.js';
import { defineQueue, JobRunner, scheduleIdempotencyKey } from './runner.js';
import { parseTraceParent } from './trace.js';

const logger = pino({ level: 'silent' });
const PARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

/** A queue name of its own for each test: `domain.action`, letters and underscores only. */
function queueName(action: string): string {
  const suffix = Array.from(randomBytes(8), (byte) => String.fromCharCode(97 + (byte % 26)));
  return `test.${action}_${suffix.join('')}`;
}

describe('job queue', () => {
  let db: Db;

  beforeAll(() => {
    db = createDb({ connectionString: inject('databaseUrl') });
  });

  afterAll(async () => {
    await db.destroy();
  });

  interface AddOptions {
    payload?: JsonObject;
    /** Seconds from now; negative is in the past. */
    runIn?: number;
    priority?: number;
    maxAttempts?: number;
  }

  async function add(queue: string, options: AddOptions = {}): Promise<string> {
    const job = await enqueueJob(db, {
      queue,
      payload: options.payload ?? {},
      idempotencyKey: randomUUID(),
      ...(options.runIn === undefined
        ? {}
        : { runAt: new Date(Date.now() + options.runIn * 1000) }),
      ...(options.priority === undefined ? {} : { priority: options.priority }),
      ...(options.maxAttempts === undefined ? {} : { maxAttempts: options.maxAttempts }),
    });
    return job.id;
  }

  async function jobRow(id: string) {
    return db.selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
  }

  /** Seconds from the database's now() to the job's run_at. */
  async function delayOf(id: string): Promise<number> {
    const result = await sql<{ seconds: number }>`
      SELECT extract(epoch FROM run_at - now())::float8 AS seconds FROM jobs WHERE id = ${id}
    `.execute(db);
    return result.rows[0]?.seconds ?? Number.NaN;
  }

  async function makeDue(id: string): Promise<void> {
    await db
      .updateTable('jobs')
      .set({ run_at: sql<Date>`now()` })
      .where('id', '=', id)
      .execute();
  }

  it('claims the lowest priority value first, then the oldest run_at, and skips jobs not due', async () => {
    const queue = queueName('order');
    const notDue = await add(queue, { runIn: 60 });
    const lowPriority = await add(queue, { priority: 200, runIn: -30 });
    const oldest = await add(queue, { runIn: -20 });
    const newer = await add(queue, { runIn: -10 });
    const urgent = await add(queue, { priority: 10, runIn: -1 });
    await add(queueName('other'), { runIn: -60 });

    const claimed: string[] = [];
    for (
      let job = await claimJob(db, queue, 'w1');
      job !== undefined;
      job = await claimJob(db, queue, 'w1')
    ) {
      expect(job.status).toBe('running');
      expect(job.locked_by).toBe('w1');
      expect(job.attempts).toBe(1);
      claimed.push(job.id);
    }

    expect(claimed).toEqual([urgent, oldest, newer, lowPriority]);
    expect((await jobRow(notDue)).status).toBe('queued');
  });

  it('never hands the same job to two workers', async () => {
    const queue = queueName('race');
    const ids = await Promise.all(Array.from({ length: 30 }, () => add(queue)));

    const claims = await Promise.all(
      Array.from({ length: 6 }, async (_, worker) => {
        const mine: string[] = [];
        for (
          let job = await claimJob(db, queue, `w${String(worker)}`);
          job !== undefined;
          job = await claimJob(db, queue, `w${String(worker)}`)
        ) {
          mine.push(job.id);
        }
        return mine;
      }),
    );

    const claimed = claims.flat();
    expect(claimed).toHaveLength(ids.length);
    expect(new Set(claimed)).toEqual(new Set(ids));
  });

  it('retries after 5 s × 2^attempts and kills the job after max_attempts', async () => {
    const queue = queueName('retry');
    const id = await add(queue, { maxAttempts: 2 });

    await claimJob(db, queue, 'w1');
    await expect(retryJob(db, id, 'w1', 'Error: first')).resolves.toBe('queued');
    const queued = await jobRow(id);
    expect(queued).toMatchObject({
      status: 'queued',
      attempts: 1,
      last_error: 'Error: first',
      locked_by: null,
      locked_at: null,
      finished_at: null,
    });
    const firstDelay = await delayOf(id);
    expect(firstDelay).toBeGreaterThan(9);
    expect(firstDelay).toBeLessThanOrEqual(10);
    await expect(claimJob(db, queue, 'w1')).resolves.toBeUndefined();

    await makeDue(id);
    await claimJob(db, queue, 'w1');
    await expect(retryJob(db, id, 'w1', 'Error: second')).resolves.toBe('dead');
    const dead = await jobRow(id);
    expect(dead).toMatchObject({ status: 'dead', attempts: 2, last_error: 'Error: second' });
    expect(dead.finished_at).toBeInstanceOf(Date);
  });

  it('caps the retry delay at an hour', async () => {
    const queue = queueName('cap');
    const id = await add(queue, { maxAttempts: 20 });
    await db.updateTable('jobs').set({ attempts: 11 }).where('id', '=', id).execute();
    await claimJob(db, queue, 'w1');

    await expect(retryJob(db, id, 'w1', 'Error: again')).resolves.toBe('queued');
    const capped = await delayOf(id);
    expect(capped).toBeGreaterThan(3_599);
    expect(capped).toBeLessThanOrEqual(3_600);
  });

  it('ignores the outcome reported by a worker that lost the job', async () => {
    const queue = queueName('lost');
    const id = await add(queue);
    await claimJob(db, queue, 'w1');
    await db.updateTable('jobs').set({ locked_by: 'w2' }).where('id', '=', id).execute();

    await expect(completeJob(db, id, 'w1')).resolves.toBe(false);
    await expect(retryJob(db, id, 'w1', 'Error: late')).resolves.toBeUndefined();
    await expect(killJob(db, id, 'w1', 'Error: late')).resolves.toBe(false);
    expect(await jobRow(id)).toMatchObject({
      status: 'running',
      locked_by: 'w2',
      last_error: null,
    });

    await expect(completeJob(db, id, 'w2')).resolves.toBe(true);
    expect((await jobRow(id)).status).toBe('succeeded');
  });

  it('queues again jobs locked for more than five minutes, and kills those out of attempts', async () => {
    const queue = queueName('stuck');
    const stuck = await add(queue);
    const exhausted = await add(queue, { maxAttempts: 1 });
    const fresh = await add(queue);
    let claimed = 0;
    while ((await claimJob(db, queue, 'w1')) !== undefined) claimed += 1;
    expect(claimed).toBe(3);
    await db
      .updateTable('jobs')
      .set({ locked_at: sql<Date>`now() - make_interval(secs => ${STUCK_JOB_SECONDS + 60})` })
      .where('id', 'in', [stuck, exhausted])
      .execute();

    await expect(reclaimStuckJobs(db)).resolves.toBeGreaterThanOrEqual(2);

    expect(await jobRow(stuck)).toMatchObject({ status: 'queued', locked_by: null });
    expect((await jobRow(stuck)).last_error).toMatch(/^Lock expired/);
    expect(await jobRow(exhausted)).toMatchObject({ status: 'dead', locked_by: null });
    expect(await jobRow(fresh)).toMatchObject({ status: 'running', locked_by: 'w1' });
  });

  describe('JobRunner', () => {
    it('keeps to the queue concurrency and passes the trace on to follow-up jobs', async () => {
      const queue = queueName('work');
      const followUps = queueName('follow');
      let running = 0;
      let maxRunning = 0;
      const runner = new JobRunner(db, logger, {
        pollIntervalMs: 20,
        queues: [
          defineQueue({
            queue,
            schema: z.strictObject({ n: z.number() }),
            concurrency: 3,
            handle: async (payload, context) => {
              running += 1;
              maxRunning = Math.max(maxRunning, running);
              await delay(150);
              running -= 1;
              await enqueueJob(db, {
                queue: followUps,
                payload: { n: payload.n },
                idempotencyKey: `${followUps}:${String(payload.n)}`,
                traceParent: context.traceParent,
              });
            },
          }),
        ],
      });
      const ids: string[] = [];
      for (let n = 0; n < 9; n += 1) {
        const job = await enqueueJob(db, {
          queue,
          payload: { n },
          idempotencyKey: randomUUID(),
          traceParent: n === 0 ? PARENT : null,
        });
        ids.push(job.id);
      }

      runner.start();
      try {
        await waitFor(
          async () => {
            const done = await db
              .selectFrom('jobs')
              .select('id')
              .where('id', 'in', ids)
              .where('status', '=', 'succeeded')
              .execute();
            return done.length === ids.length;
          },
          { what: 'all jobs to succeed' },
        );
      } finally {
        await runner.stop();
      }

      expect(maxRunning).toBe(3);
      const children = await db
        .selectFrom('jobs')
        .select(['payload', 'trace_parent'])
        .where('queue', '=', followUps)
        .execute();
      expect(children).toHaveLength(9);
      const child = children.find((row) => JSON.stringify(row.payload) === '{"n":0}');
      const childTrace = parseTraceParent(child?.trace_parent);
      expect(childTrace?.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
      expect(childTrace?.spanId).not.toBe('00f067aa0ba902b7');
      // Jobs without a parent start traces of their own.
      const traceIds = new Set(children.map((row) => parseTraceParent(row.trace_parent)?.traceId));
      expect(traceIds.size).toBe(9);
    });

    it('kills a job whose payload does not match the schema, and retries one that throws', async () => {
      const queue = queueName('strict');
      const runner = new JobRunner(db, logger, {
        queues: [
          defineQueue({
            queue,
            schema: z.strictObject({ n: z.number() }),
            handle: () => Promise.reject(new Error('handler refused')),
          }),
        ],
      });
      const invalid = await add(queue, { payload: { n: 'one' } });
      await runner.runNext(queue);
      const dead = await jobRow(invalid);
      expect(dead.status).toBe('dead');
      expect(dead.last_error).toMatch(/^PermanentJobError: Invalid payload/);

      const failing = await add(queue, { payload: { n: 1 } });
      await runner.runNext(queue);
      expect(await jobRow(failing)).toMatchObject({
        status: 'queued',
        attempts: 1,
        last_error: 'Error: handler refused',
      });
    });

    it('enqueues a scheduled job once per period, however many runners run the schedule', async () => {
      const queue = queueName('tick');
      const runners = [1, 2].map(
        () =>
          new JobRunner(db, logger, {
            pollIntervalMs: 50,
            queues: [],
            schedules: [{ queue, everyMs: 1_000 }],
          }),
      );
      for (const runner of runners) runner.start();
      await delay(2_300);
      await Promise.all(runners.map((runner) => runner.stop()));

      const jobs = await db
        .selectFrom('jobs')
        .select(['idempotency_key', 'run_at', 'trace_parent'])
        .where('queue', '=', queue)
        .orderBy('run_at')
        .execute();
      // 2.3 s span three or four periods; two runners still give one job per period.
      expect(jobs.length).toBeGreaterThanOrEqual(3);
      expect(jobs.length).toBeLessThanOrEqual(4);
      const seconds = jobs.map((job) => job.run_at.getTime() / 1_000);
      expect(seconds.slice(1).map((second, index) => second - (seconds[index] ?? 0))).toEqual(
        Array.from({ length: seconds.length - 1 }, () => 1),
      );
      for (const job of jobs) {
        expect(job.run_at.getUTCMilliseconds()).toBe(0);
        expect(job.idempotency_key).toBe(scheduleIdempotencyKey(queue, job.run_at));
        expect(parseTraceParent(job.trace_parent)).toBeDefined();
      }
    });

    it('refuses duplicate queues and schedules faster than once a second', () => {
      const queue = defineQueue({
        queue: 'test.dupe',
        schema: z.strictObject({}),
        handle: () => Promise.resolve(),
      });
      expect(() => new JobRunner(db, logger, { queues: [queue, queue] })).toThrow(/twice/);
      expect(
        () =>
          new JobRunner(db, logger, {
            queues: [],
            schedules: [{ queue: 'test.fast', everyMs: 500 }],
          }),
      ).toThrow(/once a second/);
    });
  });
});
