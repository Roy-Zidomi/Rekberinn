import { pino } from 'pino';

import { parseEnv } from './env.js';

const env = parseEnv(process.env);
const logger = pino({ level: env.LOG_LEVEL, base: { service: 'worker' } });

/**
 * Entry point of the worker. The roles (job runner, indexer, relayer, keeper, notifier)
 * are added in phase 3; for now the process only starts, logs and shuts down cleanly.
 */
function main(): void {
  logger.info({ nodeEnv: env.NODE_ENV }, 'worker started');

  // Keeps the event loop alive until a signal arrives.
  const keepAlive = setInterval(() => undefined, 60_000);

  const shutdown = (signal: NodeJS.Signals): void => {
    logger.info({ signal }, 'worker stopping');
    clearInterval(keepAlive);
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

main();
