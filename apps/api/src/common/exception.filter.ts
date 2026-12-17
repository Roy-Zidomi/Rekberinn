import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { PinoLogger } from 'nestjs-pino';

import { ApiError, type ErrorBody } from './api-error.js';

const CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'TOO_MANY_REQUESTS',
};

const INTERNAL = {
  status: 500,
  error: { code: 'INTERNAL', message: 'Internal server error' },
} as const;

interface Described {
  status: number;
  error: ErrorBody['error'];
}

/** Errors raised by Express middleware such as the JSON body parser (`http-errors`). */
interface MiddlewareHttpError {
  status: number;
  expose?: boolean;
  message: string;
}

function isMiddlewareClientError(value: unknown): value is MiddlewareHttpError {
  if (typeof value !== 'object' || value === null || !('status' in value)) return false;
  const { status } = value;
  return typeof status === 'number' && status >= 400 && status < 500 && value instanceof Error;
}

function messageOf(response: string | object, fallback: string): string {
  if (typeof response === 'string') return response;
  const { message } = response as { message?: unknown };
  return typeof message === 'string' ? message : fallback;
}

/** Maps any thrown value to a status and an error body. Server errors never leak details. */
export function describeException(exception: unknown): Described {
  if (exception instanceof ApiError) {
    return {
      status: exception.getStatus(),
      error: {
        code: exception.code,
        message: exception.message,
        ...(exception.details === undefined ? {} : { details: exception.details }),
      },
    };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    if (status >= 500) return INTERNAL;
    return {
      status,
      error: {
        code: CODES[status] ?? 'HTTP_ERROR',
        message: messageOf(exception.getResponse(), exception.message),
      },
    };
  }
  if (isMiddlewareClientError(exception)) {
    return {
      status: exception.status,
      error: {
        code: CODES[exception.status] ?? 'HTTP_ERROR',
        message: exception.expose === true ? exception.message : 'Bad request',
      },
    };
  }
  return INTERNAL;
}

/** Writes every error in the {@link ErrorBody} format and logs server errors. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ApiExceptionFilter.name);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<{ id?: unknown }>();
    const { status, error } = describeException(exception);
    if (status >= 500) {
      this.logger.error({ err: exception }, 'Request failed');
    }
    const body: ErrorBody = {
      error,
      ...(typeof request.id === 'string' ? { requestId: request.id } : {}),
    };
    this.adapterHost.httpAdapter.reply(http.getResponse(), body, status);
  }
}
