import { Controller, Get } from '@nestjs/common';

export interface HealthResponse {
  status: 'ok';
  service: 'api';
}

@Controller('health')
export class HealthController {
  /** Liveness probe. It must stay free of database and chain calls. */
  @Get()
  check(): HealthResponse {
    return { status: 'ok', service: 'api' };
  }
}
