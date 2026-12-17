import { Controller, Get, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ErrorBody } from '../common/api-error.js';
import { createTestApp, testEnv } from '../testing/app.js';

import { CurrentAuth, OptionalAuth, Public } from './auth.decorators.js';
import { AuthService } from './auth.service.js';
import type { AuthContext } from './auth.types.js';

const TOKEN = 'a'.repeat(43);
const COOKIE = `rekberin_session=${TOKEN}`;
const SESSION: AuthContext = {
  sessionId: '6f1c2a54-8c1e-4d4e-9a52-1f0e2b7c9d10',
  userId: '0b5f0c3e-5e7a-4c39-8c2d-7d7f4a1e6b21',
  walletAddress: `0x${'11'.repeat(20)}`,
  displayName: null,
  roles: [],
};

/** Stands in for the database-backed session lookup. */
const authStub = {
  resolveSession: (token: string): Promise<AuthContext | undefined> =>
    Promise.resolve(token === TOKEN ? SESSION : undefined),
  csrfToken: (sessionId: string): string => `csrf-${sessionId}`,
};
const CSRF = authStub.csrfToken(SESSION.sessionId);

@Controller('guarded')
class GuardedController {
  @Get()
  read(@CurrentAuth() auth: AuthContext): { userId: string } {
    return { userId: auth.userId };
  }

  @Post()
  write(): { ok: true } {
    return { ok: true };
  }

  @Public()
  @Post('open')
  open(@OptionalAuth() auth: AuthContext | undefined): { signedIn: boolean } {
    return { signedIn: auth !== undefined };
  }
}

function codeOf(response: Response): string {
  return (response.body as ErrorBody).error.code;
}

describe('AuthGuard', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp(testEnv(), {
      controllers: [GuardedController],
      overrides: [{ provide: AuthService, useValue: authStub }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuses routes that are not public without a live session', async () => {
    expect(codeOf(await request(app.getHttpServer()).get('/guarded').expect(401))).toBe(
      'UNAUTHENTICATED',
    );
    const unknown = await request(app.getHttpServer())
      .get('/guarded')
      .set('cookie', `rekberin_session=${'b'.repeat(43)}`)
      .expect(401);
    expect(codeOf(unknown)).toBe('UNAUTHENTICATED');
  });

  it('passes the session to the handler', async () => {
    const response = await request(app.getHttpServer())
      .get('/guarded')
      .set('cookie', COOKIE)
      .expect(200);

    expect(response.body).toEqual({ userId: SESSION.userId });
  });

  it('requires the session CSRF token on requests that change data', async () => {
    const missing = await request(app.getHttpServer())
      .post('/guarded')
      .set('cookie', COOKIE)
      .expect(403);
    const wrong = await request(app.getHttpServer())
      .post('/guarded')
      .set('cookie', COOKIE)
      .set('x-csrf-token', 'csrf-someone-else')
      .expect(403);

    expect(codeOf(missing)).toBe('CSRF_FAILED');
    expect(codeOf(wrong)).toBe('CSRF_FAILED');
    await request(app.getHttpServer())
      .post('/guarded')
      .set('cookie', COOKIE)
      .set('x-csrf-token', CSRF)
      .expect(201, { ok: true });
  });

  it('opens public routes to visitors but still checks signed-in requests', async () => {
    await request(app.getHttpServer()).post('/guarded/open').expect(201, { signedIn: false });
    await request(app.getHttpServer())
      .post('/guarded/open')
      .set('cookie', COOKIE)
      .set('x-csrf-token', CSRF)
      .expect(201, { signedIn: true });
    await request(app.getHttpServer()).post('/guarded/open').set('cookie', COOKIE).expect(403);
  });

  it('refuses requests that change data from another origin', async () => {
    const response = await request(app.getHttpServer())
      .post('/guarded/open')
      .set('origin', 'https://evil.example')
      .expect(403);

    expect(codeOf(response)).toBe('CSRF_FAILED');
    await request(app.getHttpServer())
      .post('/guarded/open')
      .set('origin', 'http://localhost:3000')
      .expect(201);
  });
});
