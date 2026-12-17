import { HttpException, HttpStatus } from '@nestjs/common';

export interface ErrorDetail {
  /** Dotted path of the offending field, e.g. `windows.ship`; empty for the whole body. */
  path: string;
  message: string;
}

/** Every error response has this shape. */
export interface ErrorBody {
  error: {
    /** Stable, upper snake case. The web app maps it to an Indonesian message. */
    code: string;
    /** English, for developers. */
    message: string;
    details?: ErrorDetail[];
  };
  /** Matches the `x-request-id` response header and the request's log lines. */
  requestId?: string;
}

/** An HTTP error with a stable code. Throw it from controllers, guards and services. */
export class ApiError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details?: ErrorDetail[],
  ) {
    super({ code, message, details }, status);
  }
}
