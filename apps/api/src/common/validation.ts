import { HttpStatus, StandardSchemaValidationPipe } from '@nestjs/common';

import { ApiError, type ErrorDetail } from './api-error.js';

interface Issue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] | undefined;
}

function pathOf(issue: Issue): string {
  return (issue.path ?? [])
    .map((segment) => (typeof segment === 'object' ? segment.key : segment))
    .map(String)
    .join('.');
}

export function validationError(issues: readonly Issue[]): ApiError {
  const details: ErrorDetail[] = issues.map((issue) => ({
    path: pathOf(issue),
    message: issue.message,
  }));
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    'Request validation failed',
    details,
  );
}

/**
 * Validates every `@Body`, `@Query` and `@Param` that declares a zod schema and passes the parsed
 * output to the handler. Failures become `VALIDATION_FAILED` with one detail per issue.
 */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({ exceptionFactory: validationError });
}
