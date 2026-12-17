import type { InjectionToken, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';

import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { ENV, parseEnv, type Env } from '../config/env.js';

/** Test-only keys, never used outside tests. */
const TEST_SESSION_SECRET = Buffer.alloc(32, 1).toString('base64');
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7);
export const TEST_TRACKING_HMAC_KEY = Buffer.alloc(32, 8);

/** A valid environment for tests. Unit tests point DATABASE_URL at a port nothing listens on. */
export function testEnv(overrides: NodeJS.ProcessEnv = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://rekberin:rekberin@127.0.0.1:1/none',
    DEMO_MODE: 'true',
    CHAIN_ID: '31337',
    SESSION_SECRET: TEST_SESSION_SECRET,
    ENCRYPTION_KEY: TEST_ENCRYPTION_KEY.toString('base64'),
    TRACKING_HMAC_KEY: TEST_TRACKING_HMAC_KEY.toString('base64'),
    // The addresses a fresh Anvil deployment gets, as in the EIP-712 fixture.
    ESCROW_ADDRESS: '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512',
    MIDR_ADDRESS: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
    // Presigning needs no network; integration tests point these at MinIO.
    S3_ENDPOINT: 'http://127.0.0.1:1',
    S3_ACCESS_KEY: 'test',
    S3_SECRET_KEY: 'test-secret',
    S3_BUCKET_MEDIA: 'rekberin-test-media',
    ...overrides,
  });
}

export interface ProviderOverride {
  provide: InjectionToken;
  useValue: unknown;
}

export interface TestAppOptions {
  /** Extra controllers, e.g. probes that exercise the global pipe, guard and filter. */
  controllers?: Type[];
  /** Providers to replace, e.g. a stub service. */
  overrides?: ProviderOverride[];
}

/** The real AppModule with the given environment, configured as main.ts configures it. */
export async function createTestApp(
  env: Env,
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  let builder = Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  })
    .overrideProvider(ENV)
    .useValue(env);
  for (const override of options.overrides ?? []) {
    builder = builder.overrideProvider(override.provide).useValue(override.useValue);
  }
  const moduleRef = await builder.compile();
  // Nest declares its options as classes but only reads them as plain objects.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app, env);
  await app.init();
  return app;
}
