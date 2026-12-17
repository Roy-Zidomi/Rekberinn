import type { Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';

import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { ENV, parseEnv, type Env } from '../config/env.js';

/** A valid environment for tests. Unit tests point DATABASE_URL at a port nothing listens on. */
export function testEnv(overrides: NodeJS.ProcessEnv = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://rekberin:rekberin@127.0.0.1:1/none',
    ...overrides,
  });
}

export interface TestAppOptions {
  /** Extra controllers, e.g. probes that exercise the global pipe and filter. */
  controllers?: Type[];
}

/** The real AppModule with the given environment, configured as main.ts configures it. */
export async function createTestApp(
  env: Env,
  options: TestAppOptions = {},
): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: options.controllers ?? [],
  })
    .overrideProvider(ENV)
    .useValue(env)
    .compile();
  // Nest declares its options as classes but only reads them as plain objects.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app, env);
  await app.init();
  return app;
}
