/** Cookie that carries the session token. Only the token's SHA-256 is stored (`sessions`). */
export const SESSION_COOKIE = 'rekberin_session';

/** Random bytes in a session token; base64url makes it 43 characters. */
export const SESSION_TOKEN_BYTES = 32;

/** A session lasts 7 days; signing in again starts a new one. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

/** A SIWE nonce must be used within 10 minutes of being issued. */
export const NONCE_TTL_SECONDS = 10 * 60;

/** Header that carries the CSRF token on requests that change data. */
export const CSRF_HEADER = 'x-csrf-token';
