import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';

import { AuthModule } from './auth/auth.module.js';
import { ApiExceptionFilter } from './common/exception.filter.js';
import { createValidationPipe } from './common/validation.js';
import { EnvModule } from './config/env.module.js';
import { DbModule } from './db/db.module.js';
import { DealsModule } from './deals/deals.module.js';
import { HealthController } from './health/health.controller.js';
import { LoggingModule } from './logging/logging.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';

@Module({
  imports: [EnvModule, DbModule, LoggingModule, AuthModule, DealsModule, NotificationsModule],
  controllers: [HealthController],
  providers: [
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
  ],
})
export class AppModule {}
