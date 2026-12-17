import { existsSync } from 'node:fs';

import type { TestProject } from 'vitest/node';

import { createTestDatabase } from './src/testing.js';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/** Recreates rekberin_test_db from db/migrations before the integration tests of this package. */
export default async function setup(project: TestProject): Promise<void> {
  const envFile = new URL('../../.env', import.meta.url);
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const baseUrl = process.env.DATABASE_URL;
  if (baseUrl === undefined || baseUrl === '') {
    throw new Error('DATABASE_URL is not set: start Docker Compose and create .env first');
  }
  project.provide('databaseUrl', await createTestDatabase(baseUrl, 'rekberin_test_db'));
}
