import { Global, Module } from '@nestjs/common';

import { ENV, parseEnv, type Env } from './env.js';

/** Provides the validated environment everywhere. Tests override the `ENV` provider. */
@Global()
@Module({
  providers: [{ provide: ENV, useFactory: (): Env => parseEnv(process.env) }],
  exports: [ENV],
})
export class EnvModule {}
