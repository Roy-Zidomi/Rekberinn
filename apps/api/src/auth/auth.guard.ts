import {
  HttpStatus,
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { safeEqual } from '@rekberin/shared/crypto';

import { ApiError } from '../common/api-error.js';
import { ENV, type Env } from '../config/env.js';

import { CSRF_HEADER, SESSION_COOKIE } from './auth.constants.js';
import { IS_PUBLIC } from './auth.decorators.js';
import { AuthService } from './auth.service.js';
import type { AuthRequest } from './auth.types.js';
import { readCookie } from './cookies.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard: reads the session cookie into `request.auth`, refuses routes that are not
 * `@Public()` without a session, and checks every request that changes data for CSRF. A request
 * from another origin is refused outright; a signed-in one must also carry the session's token.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<AuthRequest>();

    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    request.auth = token === undefined ? undefined : await this.auth.resolveSession(token);

    const isPublic =
      this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    if (request.auth === undefined && !isPublic) {
      throw new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', 'Sign in first');
    }

    if (!SAFE_METHODS.has(request.method)) this.checkCsrf(request);
    return true;
  }

  private checkCsrf(request: AuthRequest): void {
    const { origin } = request.headers;
    if (origin !== undefined && origin !== this.env.WEB_ORIGIN) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'CSRF_FAILED',
        'Requests from other sites are refused',
      );
    }
    if (request.auth === undefined) return;

    const token = request.headers[CSRF_HEADER];
    if (
      typeof token !== 'string' ||
      !safeEqual(token, this.auth.csrfToken(request.auth.sessionId))
    ) {
      throw new ApiError(HttpStatus.FORBIDDEN, 'CSRF_FAILED', 'The CSRF token is missing or wrong');
    }
  }
}
