import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import type { Env } from './config/env.js';

/** Application settings shared by main.ts and the tests, so both run the same app. */
export function configureApp(app: NestExpressApplication, env: Env): void {
  app.disable('x-powered-by');
  app.enableCors({
    origin: env.WEB_ORIGIN,
    credentials: true,
    allowedHeaders: ['content-type', 'x-csrf-token', 'x-request-id'],
    exposedHeaders: ['x-request-id'],
  });
  app.enableShutdownHooks();

  const document = new DocumentBuilder()
    .setTitle('Rekberin API')
    .setDescription(
      'Escrow deals on RekberinEscrow: SIWE sessions, deal drafts and signed offers. ' +
        'Money is a decimal string of mIDR base units (Rp1 = 100); hashes are 0x hex.',
    )
    .setVersion('0.2.0')
    .build();
  SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, document));
}
