import { NestFactory } from '@nestjs/core';

import { AppModule } from './app.module.js';

/** Port 3000 belongs to the web app, so the API listens on 4000 unless API_PORT says otherwise. */
const DEFAULT_PORT = 4000;

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  await app.listen(Number(process.env.API_PORT ?? DEFAULT_PORT));
}

await bootstrap();
