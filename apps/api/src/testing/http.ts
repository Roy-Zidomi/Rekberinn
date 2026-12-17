import type { NestExpressApplication } from '@nestjs/platform-express';
import request, { type Response, type Test } from 'supertest';

import type { ErrorBody } from '../common/api-error.js';

import type { TestSession } from './siwe.js';

/** Requests as a browser sends them: with the session cookie and, for writes, the CSRF token. */
export function client(app: NestExpressApplication, session?: TestSession) {
  const server = app.getHttpServer();
  const signed = (test: Test): Test =>
    session === undefined
      ? test
      : test.set('cookie', session.cookie).set('x-csrf-token', session.csrfToken);
  return {
    get: (path: string): Test => signed(request(server).get(path)),
    post: (path: string): Test => signed(request(server).post(path)),
  };
}

/** The stable error code of an error response. */
export function errorCode(response: Response): string {
  return (response.body as ErrorBody).error.code;
}
