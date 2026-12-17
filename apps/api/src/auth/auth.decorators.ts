import {
  createParamDecorator,
  HttpStatus,
  SetMetadata,
  type CustomDecorator,
  type ExecutionContext,
} from '@nestjs/common';

import { ApiError } from '../common/api-error.js';

import type { AuthContext, AuthRequest } from './auth.types.js';

export const IS_PUBLIC = 'rekberin:public';

/**
 * Opens a route or controller to visitors without a session. A session cookie, when present, is
 * still read, and requests that change data still pass the CSRF checks.
 */
export const Public = (): CustomDecorator => SetMetadata(IS_PUBLIC, true);

/** The signed-in user. Use it on routes that are not {@link Public}. */
export const CurrentAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthContext => {
    const { auth } = context.switchToHttp().getRequest<AuthRequest>();
    if (auth === undefined) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', 'Sign in first');
    }
    return auth;
  },
);

/** The signed-in user if there is one, on {@link Public} routes. */
export const OptionalAuth = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthContext | undefined =>
    context.switchToHttp().getRequest<AuthRequest>().auth,
);
