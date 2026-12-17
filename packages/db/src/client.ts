import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

import type { DB } from './generated/types.js';

/** Typed Kysely instance for the Rekberin schema. */
export type Db = Kysely<DB>;

export interface CreateDbOptions {
  /** PostgreSQL connection string, normally `DATABASE_URL`. */
  connectionString: string;
  /** Maximum number of pooled connections. Defaults to the `pg` default (10). */
  maxConnections?: number;
  /** Name shown in `pg_stat_activity`, e.g. `rekberin-api`. */
  applicationName?: string;
}

/**
 * Creates the Kysely client. Nothing connects until the first query runs.
 *
 * The `pg` defaults are kept on purpose: `numeric` and `bigint` columns come back as strings,
 * which is what the money rule requires (base units are never a JavaScript `number`).
 */
export function createDb(options: CreateDbOptions): Db {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    ...(options.maxConnections === undefined ? {} : { max: options.maxConnections }),
    ...(options.applicationName === undefined ? {} : { application_name: options.applicationName }),
  });

  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
