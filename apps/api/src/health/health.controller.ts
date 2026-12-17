import { Controller, Get, HttpStatus, Inject } from '@nestjs/common';
import { sql, type Db } from '@rekberin/db';

import { Public } from '../auth/auth.decorators.js';
import { ApiError } from '../common/api-error.js';
import { DB } from '../db/db.module.js';

export interface HealthResponse {
  status: 'ok';
  service: 'api';
}

export interface ReadinessResponse {
  status: 'ok';
  checks: { database: 'ok' };
}

@Public()
@Controller('health')
export class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Liveness probe. It must stay free of database and chain calls. */
  @Get()
  check(): HealthResponse {
    return { status: 'ok', service: 'api' };
  }

  /** Readiness probe: the API can serve requests only while Postgres answers. */
  @Get('ready')
  async ready(): Promise<ReadinessResponse> {
    try {
      await sql`select 1`.execute(this.db);
    } catch {
      throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, 'NOT_READY', 'Database is unreachable');
    }
    return { status: 'ok', checks: { database: 'ok' } };
  }
}
