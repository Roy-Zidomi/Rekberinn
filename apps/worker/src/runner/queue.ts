/**
 * The `jobs` table as a queue (docs/02-ARSITEKTUR.md, "Antrean job"; docs/04-SKEMA-DATABASE.md,
 * "Query penting"). Every change after a claim checks that the job is still running under the
 * same worker, so a worker whose job was reclaimed cannot overwrite the next worker's result.
 */
import { sql, type Db, type Jobs, type JobStatus, type Selectable } from '@rekberin/db';

export type JobRow = Selectable<Jobs>;

/** A job locked for longer than this is assumed lost with its worker and is queued again. */
export const STUCK_JOB_SECONDS = 5 * 60;

/** Retry delay: 5 seconds × 2^attempts, at most an hour. */
export const RETRY_BASE_SECONDS = 5;
export const RETRY_MAX_SECONDS = 3_600;

/** `last_error` keeps the error message only, cut to this length; stacks stay in the logs. */
const MAX_ERROR_LENGTH = 2_000;

export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH - 1)}…` : message;
}

/**
 * Claims the next ready job of `queue`: lowest priority value first, then the oldest `run_at`.
 * `SKIP LOCKED` lets any number of workers claim at once without ever sharing a job.
 */
export async function claimJob(
  db: Db,
  queue: string,
  workerId: string,
): Promise<JobRow | undefined> {
  return db
    .updateTable('jobs')
    .set({
      status: 'running',
      locked_by: workerId,
      locked_at: sql<Date>`now()`,
      attempts: sql<number>`attempts + 1`,
    })
    .where(
      'id',
      '=',
      db
        .selectFrom('jobs')
        .select('id')
        .where('queue', '=', queue)
        .where('status', '=', 'queued')
        .where('run_at', '<=', sql<Date>`now()`)
        .orderBy('priority')
        .orderBy('run_at')
        .limit(1)
        .forUpdate()
        .skipLocked(),
    )
    .returningAll()
    .executeTakeFirst();
}

/** Marks a claimed job as done. False when the job is no longer this worker's. */
export async function completeJob(db: Db, id: string, workerId: string): Promise<boolean> {
  const result = await db
    .updateTable('jobs')
    .set({ status: 'succeeded', finished_at: sql<Date>`now()`, locked_by: null, locked_at: null })
    .where('id', '=', id)
    .where('status', '=', 'running')
    .where('locked_by', '=', workerId)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Records a failed attempt. The job runs again after 5 s × 2^attempts (at most an hour), or
 * becomes `dead` once it has used `max_attempts`. Returns the new status, or undefined when the
 * job is no longer this worker's.
 */
export async function retryJob(
  db: Db,
  id: string,
  workerId: string,
  error: string,
): Promise<JobStatus | undefined> {
  const row = await db
    .updateTable('jobs')
    .set({
      status: sql<JobStatus>`CASE WHEN attempts >= max_attempts THEN 'dead'::job_status ELSE 'queued'::job_status END`,
      run_at: sql<Date>`now() + make_interval(secs => least(${RETRY_BASE_SECONDS} * power(2, attempts), ${RETRY_MAX_SECONDS}))`,
      last_error: error,
      locked_by: null,
      locked_at: null,
      finished_at: sql<Date | null>`CASE WHEN attempts >= max_attempts THEN now() END`,
    })
    .where('id', '=', id)
    .where('status', '=', 'running')
    .where('locked_by', '=', workerId)
    .returning('status')
    .executeTakeFirst();
  return row?.status;
}

/** Ends a job that can never succeed, such as one with an invalid payload, without retries. */
export async function killJob(
  db: Db,
  id: string,
  workerId: string,
  error: string,
): Promise<boolean> {
  const result = await db
    .updateTable('jobs')
    .set({
      status: 'dead',
      last_error: error,
      finished_at: sql<Date>`now()`,
      locked_by: null,
      locked_at: null,
    })
    .where('id', '=', id)
    .where('status', '=', 'running')
    .where('locked_by', '=', workerId)
    .executeTakeFirst();
  return result.numUpdatedRows === 1n;
}

/**
 * Queues again every job locked for more than 5 minutes, whose worker presumably died. A job that
 * already used all its attempts becomes `dead` instead, so a job that crashes its worker every
 * time cannot loop forever. Returns how many jobs were reclaimed.
 */
export async function reclaimStuckJobs(db: Db): Promise<number> {
  const result = await db
    .updateTable('jobs')
    .set({
      status: sql<JobStatus>`CASE WHEN attempts >= max_attempts THEN 'dead'::job_status ELSE 'queued'::job_status END`,
      last_error: `Lock expired: running for more than ${String(STUCK_JOB_SECONDS)} seconds`,
      finished_at: sql<Date | null>`CASE WHEN attempts >= max_attempts THEN now() END`,
      locked_by: null,
      locked_at: null,
    })
    .where('status', '=', 'running')
    .where('locked_at', '<', sql<Date>`now() - make_interval(secs => ${STUCK_JOB_SECONDS})`)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}
