/**
 * Generic job runner over the `jobs` table. Each queue has its own handler, payload schema and
 * concurrency; schedules enqueue periodic jobs such as `keeper.scan` through the same table, so
 * no work runs on an ad-hoc timer (CLAUDE.md, rule 2).
 */
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

import { enqueueJob, type Db, type JsonObject } from '@rekberin/db';
import type { Logger } from 'pino';
import { z } from 'zod';

import { claimJob, completeJob, errorMessage, killJob, retryJob, type JobRow } from './queue.js';
import { childTrace, formatTraceParent, newTraceParent } from './trace.js';

/** A failure that retrying cannot fix, such as an invalid payload: the job dies at once. */
export class PermanentJobError extends Error {
  override name = 'PermanentJobError';
}

export interface JobContext {
  readonly id: string;
  readonly queue: string;
  /** 1 on the first try. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Give this to the jobs this one enqueues, so their work continues the same trace. */
  readonly traceParent: string;
  readonly logger: Logger;
}

export interface QueueHandler<S extends z.ZodType> {
  /** `domain.action`, e.g. `offer.expire`. */
  queue: string;
  schema: S;
  /** Jobs of this queue that one process runs at the same time. Defaults to 1. */
  concurrency?: number;
  handle(payload: z.output<S>, context: JobContext): Promise<void>;
}

/** A handler with its payload type erased, ready for the runner. */
export interface RegisteredQueue {
  readonly queue: string;
  readonly concurrency: number;
  run(payload: unknown, context: JobContext): Promise<void>;
}

/** Binds a handler to its payload schema; an invalid payload kills the job without retries. */
export function defineQueue<S extends z.ZodType>(handler: QueueHandler<S>): RegisteredQueue {
  const concurrency = handler.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`Concurrency of ${handler.queue} must be a positive integer`);
  }
  return {
    queue: handler.queue,
    concurrency,
    run: async (payload, context) => {
      const parsed = handler.schema.safeParse(payload);
      if (!parsed.success) {
        throw new PermanentJobError(`Invalid payload: ${z.prettifyError(parsed.error)}`);
      }
      await handler.handle(parsed.data, context);
    },
  };
}

/** Enqueues one job of `queue` per period, however many workers run the schedule. */
export interface Schedule {
  queue: string;
  everyMs: number;
  payload?: JsonObject;
}

/** The idempotency key of a scheduled job: the queue and the start of its period. */
export function scheduleIdempotencyKey(queue: string, periodStart: Date): string {
  return `${queue}:${periodStart.toISOString()}`;
}

export interface JobRunnerOptions {
  queues: readonly RegisteredQueue[];
  schedules?: readonly Schedule[];
  /** Wait between polls of an empty queue. Defaults to 1 second. */
  pollIntervalMs?: number;
  /** Shown in `jobs.locked_by`. Defaults to host, process id and a random suffix. */
  workerId?: string;
}

const DEFAULT_POLL_INTERVAL_MS = 1_000;

export class JobRunner {
  readonly workerId: string;
  private readonly queues: readonly RegisteredQueue[];
  private readonly schedules: readonly Schedule[];
  private readonly pollIntervalMs: number;
  private readonly controller = new AbortController();
  private readonly loops: Promise<void>[] = [];

  constructor(
    private readonly db: Db,
    private readonly logger: Logger,
    options: JobRunnerOptions,
  ) {
    const names = options.queues.map((queue) => queue.queue);
    const duplicate = names.find((name, index) => names.indexOf(name) !== index);
    if (duplicate !== undefined) throw new Error(`Queue ${duplicate} is registered twice`);
    this.queues = options.queues;
    this.schedules = options.schedules ?? [];
    for (const schedule of this.schedules) {
      if (!Number.isInteger(schedule.everyMs) || schedule.everyMs < 1_000) {
        throw new Error(`Schedule of ${schedule.queue} must repeat at most once a second`);
      }
    }
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.workerId =
      options.workerId ?? `${hostname()}:${String(process.pid)}:${randomBytes(3).toString('hex')}`;
  }

  /** Starts polling every queue and running the schedules. */
  start(): void {
    if (this.loops.length > 0) throw new Error('The runner is already started');
    for (const queue of this.queues) this.loops.push(this.pump(queue));
    if (this.schedules.length > 0) this.loops.push(this.schedule());
    this.logger.info(
      { workerId: this.workerId, queues: this.queues.map((queue) => queue.queue) },
      'job runner started',
    );
  }

  /** Stops claiming jobs and waits for the jobs in progress to finish. */
  async stop(): Promise<void> {
    this.controller.abort();
    await Promise.allSettled(this.loops);
    this.logger.info({ workerId: this.workerId }, 'job runner stopped');
  }

  /**
   * Claims and runs one job of `queue`, if one is ready. The polling loops use it, and tests can
   * call it to run a queue step by step. Returns the job, or undefined when none was ready.
   */
  async runNext(queueName: string): Promise<JobRow | undefined> {
    const queue = this.queues.find((candidate) => candidate.queue === queueName);
    if (queue === undefined) throw new Error(`Queue ${queueName} is not registered`);
    const job = await claimJob(this.db, queue.queue, this.workerId);
    if (job !== undefined) await this.execute(queue, job);
    return job;
  }

  private async pump(queue: RegisteredQueue): Promise<void> {
    const signal = this.controller.signal;
    const inFlight = new Set<Promise<void>>();
    while (!signal.aborted) {
      if (inFlight.size >= queue.concurrency) {
        await Promise.race(inFlight);
        continue;
      }
      let job: JobRow | undefined;
      try {
        job = await claimJob(this.db, queue.queue, this.workerId);
      } catch (error) {
        this.logger.error({ err: error, queue: queue.queue }, 'claiming a job failed');
      }
      if (job === undefined) {
        await this.pause(this.pollIntervalMs);
        continue;
      }
      const task: Promise<void> = this.execute(queue, job).finally(() => inFlight.delete(task));
      inFlight.add(task);
    }
    await Promise.allSettled(inFlight);
  }

  /** Runs one claimed job and records the outcome. Never throws. */
  private async execute(queue: RegisteredQueue, job: JobRow): Promise<void> {
    const trace = childTrace(job.trace_parent);
    const logger = this.logger.child({
      jobId: job.id,
      queue: job.queue,
      attempt: job.attempts,
      traceId: trace.traceId,
    });
    const context: JobContext = {
      id: job.id,
      queue: job.queue,
      attempt: job.attempts,
      maxAttempts: job.max_attempts,
      traceParent: formatTraceParent(trace),
      logger,
    };
    const started = performance.now();
    try {
      await queue.run(job.payload, context);
      const completed = await completeJob(this.db, job.id, this.workerId);
      logger.info(
        { durationMs: Math.round(performance.now() - started), completed },
        completed ? 'job succeeded' : 'job finished after its lock was lost',
      );
    } catch (error) {
      const message = errorMessage(error);
      try {
        if (error instanceof PermanentJobError) {
          await killJob(this.db, job.id, this.workerId, message);
          logger.error({ err: error }, 'job failed permanently');
        } else {
          const status = await retryJob(this.db, job.id, this.workerId, message);
          logger.warn(
            { err: error, status },
            status === 'dead' ? 'job failed its last attempt' : 'job failed and will be retried',
          );
        }
      } catch (recordError) {
        logger.error({ err: recordError, cause: message }, 'recording a job failure failed');
      }
    }
  }

  private async schedule(): Promise<void> {
    const signal = this.controller.signal;
    const lastPeriod = new Map<string, number>();
    while (!signal.aborted) {
      for (const schedule of this.schedules) {
        const period = Math.floor(Date.now() / schedule.everyMs) * schedule.everyMs;
        if (lastPeriod.get(schedule.queue) === period) continue;
        const periodStart = new Date(period);
        try {
          await enqueueJob(this.db, {
            queue: schedule.queue,
            payload: schedule.payload ?? {},
            idempotencyKey: scheduleIdempotencyKey(schedule.queue, periodStart),
            runAt: periodStart,
            traceParent: newTraceParent(),
          });
          lastPeriod.set(schedule.queue, period);
        } catch (error) {
          this.logger.error({ err: error, queue: schedule.queue }, 'scheduling a job failed');
        }
      }
      await this.pause(this.pollIntervalMs);
    }
  }

  /** Waits, or returns early when the runner stops. */
  private async pause(ms: number): Promise<void> {
    try {
      await delay(ms, undefined, { signal: this.controller.signal });
    } catch {
      // Aborted: the runner is stopping.
    }
  }
}
