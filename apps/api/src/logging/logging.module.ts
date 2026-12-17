import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { LoggerModule, type Params } from 'nestjs-pino';

import { ENV, type Env } from '../config/env.js';

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Reuses a well-formed `x-request-id` from the caller, otherwise makes one, and echoes it. */
export function requestId(request: IncomingMessage, response: ServerResponse): string {
  const header = request.headers['x-request-id'];
  const id = typeof header === 'string' && REQUEST_ID.test(header) ? header : randomUUID();
  response.setHeader('x-request-id', id);
  return id;
}

/** Log fields that may carry credentials; they never reach the logs (CLAUDE.md, rule 7). */
export const REDACTED_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
];

export function loggerParams(env: Env): Params {
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      genReqId: requestId,
      redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
      autoLogging: { ignore: (request) => request.url?.startsWith('/health') === true },
      customLogLevel: (_request, response, error) => {
        if (error !== undefined || response.statusCode >= 500) return 'error';
        return response.statusCode >= 400 ? 'warn' : 'info';
      },
    },
  };
}

/** JSON request and application logs through pino (docs/02-ARSITEKTUR.md, "Observability"). */
export const LoggingModule = LoggerModule.forRootAsync({
  inject: [ENV],
  useFactory: loggerParams,
});
