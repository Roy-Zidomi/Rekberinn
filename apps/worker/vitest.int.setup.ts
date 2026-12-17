import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createTestDatabase } from '@rekberin/db/testing';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    rpcUrl: string;
  }
}

/**
 * Before the integration tests of the worker: recreates rekberin_test_worker from db/migrations,
 * and builds the contracts, which each chain test deploys afresh on the Anvil of Docker Compose.
 */
export default async function setup(project: TestProject): Promise<void> {
  const envFile = new URL('../../.env', import.meta.url);
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const baseUrl = process.env.DATABASE_URL;
  if (baseUrl === undefined || baseUrl === '') {
    throw new Error('DATABASE_URL is not set: start Docker Compose and create .env first');
  }
  const rpcUrl = process.env.RPC_URL;
  if (rpcUrl === undefined || rpcUrl === '') {
    throw new Error('RPC_URL is not set: start Docker Compose and create .env first');
  }

  try {
    execFileSync(
      'forge',
      ['build', '--root', fileURLToPath(new URL('../../contracts', import.meta.url))],
      {
        stdio: 'pipe',
      },
    );
  } catch (error) {
    throw new Error('forge build failed: the chain tests need Foundry on PATH', { cause: error });
  }

  project.provide('databaseUrl', await createTestDatabase(baseUrl, 'rekberin_test_worker'));
  project.provide('rpcUrl', rpcUrl);
}
