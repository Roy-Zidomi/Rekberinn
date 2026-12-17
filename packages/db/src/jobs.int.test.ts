import { randomUUID } from 'node:crypto';

import { afterAll, describe, expect, inject, it } from 'vitest';

import { createDb } from './client.js';
import { enqueueJob } from './jobs.js';

const db = createDb({ connectionString: inject('databaseUrl'), applicationName: 'rekberin-test' });

afterAll(async () => {
  await db.destroy();
});

describe('enqueueJob', () => {
  it('inserts a queued job with the schema defaults', async () => {
    const key = `offer.expire:${randomUUID()}`;
    const job = await enqueueJob(db, {
      queue: 'offer.expire',
      payload: { dealId: randomUUID() },
      idempotencyKey: key,
    });

    expect(job.created).toBe(true);
    const row = await db
      .selectFrom('jobs')
      .selectAll()
      .where('id', '=', job.id)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      queue: 'offer.expire',
      status: 'queued',
      priority: 100,
      max_attempts: 8,
      attempts: 0,
      idempotency_key: key,
      trace_parent: null,
    });
    expect(Math.abs(row.run_at.getTime() - Date.now())).toBeLessThan(60_000);
  });

  it('keeps one job per idempotency key', async () => {
    const input = {
      queue: 'offer.expire',
      payload: { dealId: randomUUID() },
      idempotencyKey: `offer.expire:${randomUUID()}`,
      runAt: new Date(Date.now() + 3_600_000),
    };

    const first = await enqueueJob(db, input);
    const second = await enqueueJob(db, { ...input, payload: { dealId: randomUUID() } });

    expect(second).toEqual({ id: first.id, created: false });
    const rows = await db
      .selectFrom('jobs')
      .select(['payload', 'run_at'])
      .where('idempotency_key', '=', input.idempotencyKey)
      .execute();
    expect(rows).toEqual([{ payload: input.payload, run_at: input.runAt }]);
  });

  it('commits or rolls back with the surrounding transaction', async () => {
    const key = `offer.expire:${randomUUID()}`;

    await expect(
      db.transaction().execute(async (trx) => {
        await enqueueJob(trx, { queue: 'offer.expire', payload: {}, idempotencyKey: key });
        throw new Error('business change failed');
      }),
    ).rejects.toThrow('business change failed');

    const rows = await db.selectFrom('jobs').select('id').where('idempotency_key', '=', key).execute();
    expect(rows).toEqual([]);
  });

  it('refuses queue names that are not domain.action', async () => {
    await expect(
      enqueueJob(db, { queue: 'OfferExpire', payload: {}, idempotencyKey: randomUUID() }),
    ).rejects.toThrow('expected domain.action');
  });
});
