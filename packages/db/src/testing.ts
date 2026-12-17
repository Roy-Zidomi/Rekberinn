/**
 * Helpers for integration tests that run against the Postgres of Docker Compose. Import them from
 * `@rekberin/db/testing`; production code never needs them.
 */
import { readdir, readFile } from 'node:fs/promises';

import pg from 'pg';

/** db/migrations, from packages/db/src or packages/db/dist alike. */
const MIGRATIONS_DIR = new URL('../../../db/migrations/', import.meta.url);

const DATABASE_NAME = /^[a-z_][a-z0-9_]*$/;

/** The `-- migrate:up` part of a dbmate migration file. */
export function upSection(migration: string): string {
  const up = migration.indexOf('-- migrate:up');
  const down = migration.indexOf('-- migrate:down');
  if (up === -1 || down === -1 || down < up) {
    throw new Error('Expected a dbmate migration with -- migrate:up before -- migrate:down');
  }
  return migration.slice(up + '-- migrate:up'.length, down);
}

/** The connection string of database `name` on the server of `baseUrl`. */
export function databaseUrl(baseUrl: string, name: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * Drops and recreates database `name` on the server of `baseUrl`, then applies every migration in
 * db/migrations in order, each in its own transaction as dbmate does. Returns the new database's
 * connection string. Give each test package its own name so packages can run in parallel.
 */
export async function createTestDatabase(baseUrl: string, name: string): Promise<string> {
  if (!DATABASE_NAME.test(name)) {
    throw new Error(`Invalid test database name "${name}"`);
  }

  const admin = new pg.Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }

  const url = databaseUrl(baseUrl, name);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const files = (await readdir(MIGRATIONS_DIR)).filter((file) => file.endsWith('.sql')).sort();
    for (const file of files) {
      const migration = await readFile(new URL(file, MIGRATIONS_DIR), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(upSection(migration));
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed`, { cause: error });
      }
    }
  } finally {
    await client.end();
  }
  return url;
}
