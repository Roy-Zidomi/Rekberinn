import type { Db } from './client.js';
import type { JsonObject } from './generated/types.js';

/** `domain.action`, as the `jobs.queue` check requires (e.g. `wasit.analyze`). */
const QUEUE_NAME = /^[a-z]+(?:\.[a-z_]+)+$/;

export interface EnqueueJobInput {
  queue: string;
  payload: JsonObject;
  /** Required for every job (CLAUDE.md, "Konvensi"): enqueuing the same key twice is a no-op. */
  idempotencyKey: string;
  /** Earliest time the job may run. Defaults to now. */
  runAt?: Date;
  /** Lower runs first. Defaults to 100. */
  priority?: number;
  maxAttempts?: number;
  /** W3C traceparent of the request that created the job, to continue its trace. */
  traceParent?: string | null;
}

export interface EnqueuedJob {
  id: string;
  /** False when a job with the same idempotency key already existed. */
  created: boolean;
}

/**
 * Adds a job to the `jobs` table. Pass the transaction that changes the business data, so the job
 * and the change commit together or not at all (ADR-005).
 */
export async function enqueueJob(db: Db, input: EnqueueJobInput): Promise<EnqueuedJob> {
  if (!QUEUE_NAME.test(input.queue)) {
    throw new Error(`Invalid queue name "${input.queue}": expected domain.action`);
  }
  if (input.idempotencyKey === '') {
    throw new Error('A job needs an idempotency key');
  }

  const inserted = await db
    .insertInto('jobs')
    .values({
      queue: input.queue,
      payload: input.payload,
      idempotency_key: input.idempotencyKey,
      ...(input.runAt === undefined ? {} : { run_at: input.runAt }),
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      ...(input.maxAttempts === undefined ? {} : { max_attempts: input.maxAttempts }),
      trace_parent: input.traceParent ?? null,
    })
    .onConflict((conflict) => conflict.column('idempotency_key').doNothing())
    .returning('id')
    .executeTakeFirst();
  if (inserted !== undefined) {
    return { id: inserted.id, created: true };
  }

  const existing = await db
    .selectFrom('jobs')
    .select('id')
    .where('idempotency_key', '=', input.idempotencyKey)
    .executeTakeFirstOrThrow();
  return { id: existing.id, created: false };
}
