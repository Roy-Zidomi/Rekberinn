import { randomBytes } from 'node:crypto';

import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { sql, type Db, type UserRole } from '@rekberin/db';
import { hmacSha256, randomToken, sha256 } from '@rekberin/shared/crypto';
import type { Hex } from 'viem';

import { recordAudit } from '../audit/audit.js';
import { ApiError } from '../common/api-error.js';
import { ENV, type Env } from '../config/env.js';
import { DB } from '../db/db.module.js';

import { NONCE_TTL_SECONDS, SESSION_TOKEN_BYTES, SESSION_TTL_SECONDS } from './auth.constants.js';
import type { AuthContext } from './auth.types.js';
import { checkSiweMessage, isSignedBy } from './siwe.js';

/** A session token as {@link randomToken} makes it: 32 bytes in base64url. */
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface IssuedNonce {
  nonce: string;
  expiresAt: Date;
}

export interface SignInInput {
  message: string;
  signature: Hex;
  ip: string | null;
  userAgent: string | null;
}

export interface SignInResult {
  /** Goes into the session cookie and nowhere else. */
  token: string;
  auth: AuthContext;
}

function secondsFromNow(seconds: number) {
  return sql<Date>`now() + make_interval(secs => ${seconds})`;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Issues a SIWE nonce that only `walletAddress` can use, once, within 10 minutes. */
  async issueNonce(walletAddress: string): Promise<IssuedNonce> {
    // EIP-4361 nonces are alphanumeric: 16 random bytes in hex give 32 characters.
    const nonce = randomBytes(16).toString('hex');
    const row = await this.db
      .insertInto('auth_nonces')
      .values({
        nonce,
        wallet_address: walletAddress,
        expires_at: secondsFromNow(NONCE_TTL_SECONDS),
      })
      .returning('expires_at')
      .executeTakeFirstOrThrow();
    return { nonce, expiresAt: row.expires_at };
  }

  /**
   * Verifies a signed SIWE message and starts a session. The nonce is consumed in the same
   * transaction that creates the session, so a message signs in at most once.
   */
  async signIn(input: SignInInput): Promise<SignInResult> {
    const fields = checkSiweMessage(input.message, {
      origin: this.env.WEB_ORIGIN,
      chainId: this.env.CHAIN_ID,
      now: new Date(),
    });
    if (!(await isSignedBy(fields.address, input.message, input.signature))) {
      throw new ApiError(
        HttpStatus.UNAUTHORIZED,
        'SIWE_SIGNATURE_INVALID',
        'The signature does not match the sign-in message',
      );
    }

    const token = randomToken(SESSION_TOKEN_BYTES);
    const auth = await this.db.transaction().execute(async (trx) => {
      const consumed = await trx
        .updateTable('auth_nonces')
        .set({ used_at: sql<Date>`now()` })
        .where('nonce', '=', fields.nonce)
        .where('wallet_address', '=', fields.walletAddress)
        .where('used_at', 'is', null)
        .where('expires_at', '>', sql<Date>`now()`)
        .returning('nonce')
        .executeTakeFirst();
      if (consumed === undefined) {
        throw new ApiError(
          HttpStatus.UNAUTHORIZED,
          'SIWE_NONCE_INVALID',
          'The sign-in nonce is unknown, already used or expired',
        );
      }

      const user = await this.findOrCreateUser(trx, fields.walletAddress);
      if (user.deleted_at !== null) {
        throw new ApiError(HttpStatus.FORBIDDEN, 'ACCOUNT_DELETED', 'This account was deleted');
      }

      const session = await trx
        .insertInto('sessions')
        .values({
          user_id: user.id,
          token_hash: sha256(token),
          ip: input.ip,
          user_agent: input.userAgent,
          expires_at: secondsFromNow(SESSION_TTL_SECONDS),
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const roles = await trx
        .selectFrom('user_roles')
        .select('role')
        .where('user_id', '=', user.id)
        .orderBy('role')
        .execute();

      await recordAudit(trx, {
        actorUserId: user.id,
        actorKind: 'user',
        action: 'auth.login',
        entityType: 'user',
        entityId: user.id,
        data: { sessionId: session.id },
        ip: input.ip,
      });

      return {
        sessionId: session.id,
        userId: user.id,
        walletAddress: fields.walletAddress,
        displayName: user.display_name,
        roles: roles.map((row) => row.role),
      } satisfies AuthContext;
    });

    return { token, auth };
  }

  /** The live session behind a cookie token, if any. */
  async resolveSession(token: string): Promise<AuthContext | undefined> {
    if (!SESSION_TOKEN.test(token)) return undefined;
    return this.db
      .selectFrom('sessions as s')
      .innerJoin('users as u', 'u.id', 's.user_id')
      .select([
        's.id as sessionId',
        'u.id as userId',
        'u.wallet_address as walletAddress',
        'u.display_name as displayName',
      ])
      .select(
        // text[] rather than user_role[]: pg parses text arrays, not arrays of a custom enum.
        sql<UserRole[]>`coalesce(
          (select array_agg(r.role::text order by r.role) from user_roles r where r.user_id = u.id),
          '{}'
        )`.as('roles'),
      )
      .where('s.token_hash', '=', sha256(token))
      .where('s.revoked_at', 'is', null)
      .where('s.expires_at', '>', sql<Date>`now()`)
      .where('u.deleted_at', 'is', null)
      .executeTakeFirst();
  }

  /** Revokes the session. Signing out twice is harmless. */
  async signOut(auth: AuthContext, ip: string | null): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('sessions')
        .set({ revoked_at: sql<Date>`now()` })
        .where('id', '=', auth.sessionId)
        .where('revoked_at', 'is', null)
        .execute();
      await recordAudit(trx, {
        actorUserId: auth.userId,
        actorKind: 'user',
        action: 'auth.logout',
        entityType: 'user',
        entityId: auth.userId,
        data: { sessionId: auth.sessionId },
        ip,
      });
    });
  }

  /**
   * The CSRF token of a session: derived from its id, so nothing extra is stored, and useless to a
   * site that cannot read the API's responses.
   */
  csrfToken(sessionId: string): string {
    return hmacSha256(this.env.SESSION_SECRET, `csrf:${sessionId}`).toString('base64url');
  }

  private async findOrCreateUser(trx: Db, walletAddress: string) {
    // ON CONFLICT DO NOTHING leaves an existing row (and its updated_at) untouched; the select
    // then sees it, including one a concurrent sign-in has just committed.
    const created = await trx
      .insertInto('users')
      .values({ wallet_address: walletAddress })
      .onConflict((conflict) => conflict.column('wallet_address').doNothing())
      .returning(['id', 'display_name', 'deleted_at'])
      .executeTakeFirst();
    return (
      created ??
      trx
        .selectFrom('users')
        .select(['id', 'display_name', 'deleted_at'])
        .where('wallet_address', '=', walletAddress)
        .executeTakeFirstOrThrow()
    );
  }
}
