import { existsSync } from 'node:fs';

import { createTestDatabase } from '@rekberin/db/testing';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    rpcUrl: string;
  }
}

/** Recreates rekberin_test_api from db/migrations before the integration tests of the API. */
export default async function setup(project: TestProject): Promise<void> {
  const envFile = new URL('../../.env', import.meta.url);
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const baseUrl = process.env.DATABASE_URL;
  if (baseUrl === undefined || baseUrl === '') {
    throw new Error('DATABASE_URL is not set: start Docker Compose and create .env first');
  }
  project.provide('databaseUrl', await createTestDatabase(baseUrl, 'rekberin_test_api'));
  project.provide('rpcUrl', process.env.RPC_URL ?? 'http://localhost:8545');
}
