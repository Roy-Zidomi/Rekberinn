import type { NestExpressApplication } from '@nestjs/platform-express';
import { sql, type Db } from '@rekberin/db';
import { sha256 } from '@rekberin/shared/crypto';
import request, { type Response } from 'supertest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import type { ErrorBody } from '../common/api-error.js';
import { DB } from '../db/db.module.js';
import { createTestApp, testEnv } from '../testing/app.js';
import {
  requestNonce,
  sessionCookie,
  sessionSetCookie,
  signIn,
  siweMessage,
} from '../testing/siwe.js';

import type { NonceResponse, SessionResponse } from './auth.schemas.js';

function newAccount() {
  return privateKeyToAccount(generatePrivateKey());
}

function codeOf(response: Response): string {
  return (response.body as ErrorBody).error.code;
}

describe('SIWE auth', () => {
  let app: NestExpressApplication;
  let db: Db;

  beforeAll(async () => {
    app = await createTestApp(testEnv({ DATABASE_URL: inject('databaseUrl') }));
    db = app.get<Db>(DB);
  });

  afterAll(async () => {
    await app.close();
  });

  async function verify(message: string, signature: string): Promise<Response> {
    return request(app.getHttpServer()).post('/auth/verify').send({ message, signature });
  }

  it('issues a nonce that only the requesting wallet can use, for 10 minutes', async () => {
    const account = newAccount();
    const response = await request(app.getHttpServer())
      .get('/auth/nonce')
      .query({ address: account.address })
      .expect(200);
    const body = response.body as NonceResponse;

    expect(body.nonce).toMatch(/^[0-9a-f]{32}$/);
    const row = await db
      .selectFrom('auth_nonces')
      .selectAll()
      .where('nonce', '=', body.nonce)
      .executeTakeFirstOrThrow();
    expect(row.wallet_address).toBe(account.address.toLowerCase());
    expect(row.used_at).toBeNull();
    expect(new Date(body.expiresAt).getTime() - row.issued_at.getTime()).toBe(10 * 60 * 1000);
  });

  it('refuses a nonce request without a valid address', async () => {
    const response = await request(app.getHttpServer())
      .get('/auth/nonce')
      .query({ address: '0x1234' })
      .expect(400);

    expect(codeOf(response)).toBe('VALIDATION_FAILED');
  });

  it('signs in with an httpOnly cookie and stores only the hash of its token', async () => {
    const account = newAccount();
    const nonce = await requestNonce(app, account.address);
    const message = siweMessage(account.address, { nonce });
    const response = await verify(message, await account.signMessage({ message }));

    expect(response.status).toBe(200);
    const body = response.body as SessionResponse;
    expect(body.user).toEqual({
      id: expect.any(String) as string,
      walletAddress: account.address.toLowerCase(),
      displayName: null,
      roles: [],
    });
    expect(body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const setCookie = sessionSetCookie(response);
    expect(setCookie).toMatch(/^rekberin_session=[A-Za-z0-9_-]{43};/);
    expect(setCookie).toMatch(/;\s*Max-Age=604800/i);
    expect(setCookie).toMatch(/;\s*Path=\//i);
    expect(setCookie).toMatch(/;\s*HttpOnly/i);
    expect(setCookie).toMatch(/;\s*SameSite=Lax/i);
    expect(setCookie).not.toMatch(/;\s*Secure/i);

    const token = sessionCookie(response).slice('rekberin_session='.length);
    const session = await db
      .selectFrom('sessions')
      .selectAll()
      .where('user_id', '=', body.user.id)
      .executeTakeFirstOrThrow();
    expect(session.token_hash.equals(sha256(token))).toBe(true);
    expect(session.revoked_at).toBeNull();
    expect(session.expires_at.getTime() - session.created_at.getTime()).toBe(604_800_000);

    const nonceRow = await db
      .selectFrom('auth_nonces')
      .select('used_at')
      .where('nonce', '=', nonce)
      .executeTakeFirstOrThrow();
    expect(nonceRow.used_at).not.toBeNull();

    const audit = await db
      .selectFrom('audit_logs')
      .selectAll()
      .where('action', '=', 'auth.login')
      .where('entity_id', '=', body.user.id)
      .executeTakeFirstOrThrow();
    expect(audit).toMatchObject({
      actor_user_id: body.user.id,
      actor_kind: 'user',
      entity_type: 'user',
      data: { sessionId: session.id },
    });
  });

  it('signs in at most once with the same message', async () => {
    const account = newAccount();
    const message = siweMessage(account.address, {
      nonce: await requestNonce(app, account.address),
    });
    const signature = await account.signMessage({ message });

    expect((await verify(message, signature)).status).toBe(200);
    const replay = await verify(message, signature);
    expect(replay.status).toBe(401);
    expect(codeOf(replay)).toBe('SIWE_NONCE_INVALID');
  });

  it('keeps the same user across sign-ins and reports their roles', async () => {
    const account = newAccount();
    const first = await signIn(app, account);
    await db
      .insertInto('user_roles')
      .values({ user_id: first.user.id, role: 'panelist' })
      .execute();
    const second = await signIn(app, account);

    expect(second.user.id).toBe(first.user.id);
    expect(second.user.roles).toEqual(['panelist']);
    expect(second.cookie).not.toBe(first.cookie);
  });

  it('serves the session and its CSRF token to the cookie holder only', async () => {
    const session = await signIn(app, newAccount());
    const response = await request(app.getHttpServer())
      .get('/auth/session')
      .set('cookie', session.cookie)
      .expect(200);

    expect(response.body).toEqual({ user: session.user, csrfToken: session.csrfToken });
    expect(codeOf(await request(app.getHttpServer()).get('/auth/session').expect(401))).toBe(
      'UNAUTHENTICATED',
    );
    await request(app.getHttpServer())
      .get('/auth/session')
      .set('cookie', 'rekberin_session=not-a-token')
      .expect(401);
  });

  it.each([
    ['another domain', { domain: 'evil.example' }],
    ['a URI on another origin', { uri: 'https://evil.example' }],
    ['another chain', { chainId: 84532 }],
    ['an expired message', { expirationTime: new Date(Date.now() - 1000) }],
  ])('refuses a message for %s and keeps the nonce usable', async (_label, overrides) => {
    const account = newAccount();
    const nonce = await requestNonce(app, account.address);
    const wrong = siweMessage(account.address, { nonce, ...overrides });

    const response = await verify(wrong, await account.signMessage({ message: wrong }));
    expect(response.status).toBe(401);
    expect(codeOf(response)).toBe('SIWE_MESSAGE_REJECTED');

    const right = siweMessage(account.address, { nonce });
    expect((await verify(right, await account.signMessage({ message: right }))).status).toBe(200);
  });

  it('refuses a signature from another wallet and keeps the nonce usable', async () => {
    const account = newAccount();
    const message = siweMessage(account.address, {
      nonce: await requestNonce(app, account.address),
    });

    const forged = await verify(message, await newAccount().signMessage({ message }));
    expect(forged.status).toBe(401);
    expect(codeOf(forged)).toBe('SIWE_SIGNATURE_INVALID');
    expect((await verify(message, await account.signMessage({ message }))).status).toBe(200);
  });

  it('refuses a nonce issued to another wallet, or one that expired', async () => {
    const account = newAccount();
    const borrowed = siweMessage(account.address, {
      nonce: await requestNonce(app, newAccount().address),
    });
    const stolen = await verify(borrowed, await account.signMessage({ message: borrowed }));
    expect(stolen.status).toBe(401);
    expect(codeOf(stolen)).toBe('SIWE_NONCE_INVALID');

    const nonce = await requestNonce(app, account.address);
    await db
      .updateTable('auth_nonces')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('nonce', '=', nonce)
      .execute();
    const late = siweMessage(account.address, { nonce });
    const expired = await verify(late, await account.signMessage({ message: late }));
    expect(expired.status).toBe(401);
    expect(codeOf(expired)).toBe('SIWE_NONCE_INVALID');
  });

  it('refuses text that is not a SIWE message', async () => {
    const response = await verify('Sign in to Rekberin', `0x${'ab'.repeat(65)}`);

    expect(response.status).toBe(400);
    expect(codeOf(response)).toBe('SIWE_MESSAGE_INVALID');
  });

  it('refuses sign-in from another origin', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/verify')
      .set('origin', 'https://evil.example')
      .send({})
      .expect(403);

    expect(codeOf(response)).toBe('CSRF_FAILED');
  });

  it('signs out with the CSRF token, revokes the session and clears the cookie', async () => {
    const session = await signIn(app, newAccount());

    const withoutToken = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('cookie', session.cookie)
      .expect(403);
    expect(codeOf(withoutToken)).toBe('CSRF_FAILED');

    const response = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('cookie', session.cookie)
      .set('x-csrf-token', session.csrfToken)
      .expect(204);
    expect(sessionSetCookie(response)).toMatch(
      /^rekberin_session=;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)/i,
    );

    const row = await db
      .selectFrom('sessions')
      .select('revoked_at')
      .where('user_id', '=', session.user.id)
      .executeTakeFirstOrThrow();
    expect(row.revoked_at).not.toBeNull();
    await request(app.getHttpServer())
      .get('/auth/session')
      .set('cookie', session.cookie)
      .expect(401);
    await db
      .selectFrom('audit_logs')
      .select('id')
      .where('action', '=', 'auth.logout')
      .where('entity_id', '=', session.user.id)
      .executeTakeFirstOrThrow();
  });

  it('clears the cookie on sign-out without a session', async () => {
    const response = await request(app.getHttpServer()).post('/auth/logout').expect(204);

    expect(sessionSetCookie(response)).toMatch(/^rekberin_session=;/);
  });

  it('ignores expired sessions', async () => {
    const session = await signIn(app, newAccount());
    await db
      .updateTable('sessions')
      .set({ expires_at: sql<Date>`now() - interval '1 second'` })
      .where('user_id', '=', session.user.id)
      .execute();

    await request(app.getHttpServer())
      .get('/auth/session')
      .set('cookie', session.cookie)
      .expect(401);
  });
});
