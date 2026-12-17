import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Query,
  Req,
  Res,
  type CookieSerializeOptions,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { ApiNoContentResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { ENV, type Env } from '../config/env.js';

import { SESSION_COOKIE, SESSION_TTL_SECONDS } from './auth.constants.js';
import { CurrentAuth, OptionalAuth, Public } from './auth.decorators.js';
import {
  nonceQuerySchema,
  nonceResponseSchema,
  sessionResponseSchema,
  verifyBodySchema,
  type NonceQuery,
  type NonceResponse,
  type SessionResponse,
  type VerifyBody,
} from './auth.schemas.js';
import { AuthService } from './auth.service.js';
import type { AuthContext } from './auth.types.js';

/** User agents are free text; a long one is cut rather than stored whole. */
const USER_AGENT_MAX_LENGTH = 512;

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly adapterHost: HttpAdapterHost,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Step 1 of sign-in: a nonce for the SIWE message the wallet will sign. */
  @Public()
  @Get('nonce')
  @ApiOkResponse({ standardSchema: nonceResponseSchema })
  async nonce(@Query({ schema: nonceQuerySchema }) query: NonceQuery): Promise<NonceResponse> {
    const { nonce, expiresAt } = await this.auth.issueNonce(query.address);
    return { nonce, expiresAt: expiresAt.toISOString() };
  }

  /** Step 2 of sign-in: verifies the signed message and sets the session cookie. */
  @Public()
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ standardSchema: sessionResponseSchema })
  async verify(
    @Body({ schema: verifyBodySchema }) body: VerifyBody,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<SessionResponse> {
    const { token, auth } = await this.auth.signIn({
      message: body.message,
      signature: body.signature,
      ip: request.ip ?? null,
      userAgent: request.get('user-agent')?.slice(0, USER_AGENT_MAX_LENGTH) ?? null,
    });
    this.adapterHost.httpAdapter.setCookie(response, SESSION_COOKIE, token, {
      ...this.cookieOptions(),
      maxAge: SESSION_TTL_SECONDS,
    });
    return this.describe(auth);
  }

  /** The signed-in user and the CSRF token, for the web app to load on start. */
  @Get('session')
  @ApiOkResponse({ standardSchema: sessionResponseSchema })
  session(@CurrentAuth() auth: AuthContext): SessionResponse {
    return this.describe(auth);
  }

  /** Revokes the session, if any, and clears the cookie. */
  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNoContentResponse()
  async logout(
    @OptionalAuth() auth: AuthContext | undefined,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    if (auth !== undefined) await this.auth.signOut(auth, request.ip ?? null);
    this.adapterHost.httpAdapter.clearCookie(response, SESSION_COOKIE, this.cookieOptions());
  }

  private cookieOptions(): CookieSerializeOptions {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.env.NODE_ENV === 'production',
      path: '/',
    };
  }

  private describe(auth: AuthContext): SessionResponse {
    return {
      user: {
        id: auth.userId,
        walletAddress: auth.walletAddress,
        displayName: auth.displayName,
        roles: auth.roles,
      },
      csrfToken: this.auth.csrfToken(auth.sessionId),
    };
  }
}
