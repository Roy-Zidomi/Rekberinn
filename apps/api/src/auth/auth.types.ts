import type { UserRole } from '@rekberin/db';
import type { Request } from 'express';

/** The signed-in user behind a request. */
export interface AuthContext {
  sessionId: string;
  userId: string;
  /** Lowercase. */
  walletAddress: string;
  displayName: string | null;
  roles: UserRole[];
}

/** An Express request after the auth guard has read its session cookie. */
export interface AuthRequest extends Request {
  auth?: AuthContext;
}
