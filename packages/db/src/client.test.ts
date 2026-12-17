import { afterAll, describe, expect, it } from 'vitest';

import { createDb } from './index.js';

// Compiling a query needs no connection, so this runs without a database.
describe('createDb', () => {
  const db = createDb({ connectionString: 'postgres://user:pass@localhost:1/none' });

  afterAll(async () => {
    await db.destroy();
  });

  it('compiles typed queries against the generated schema', () => {
    const query = db
      .selectFrom('jobs')
      .select(['id', 'queue'])
      .where('status', '=', 'queued')
      .compile();

    expect(query.sql).toBe('select "id", "queue" from "jobs" where "status" = $1');
    expect(query.parameters).toEqual(['queued']);
  });
});
