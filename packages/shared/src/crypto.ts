/**
 * Application-level cryptography (docs/02-ARSITEKTUR.md, "Keamanan off-chain"): AES-256-GCM for
 * tracking numbers, emails and phone numbers, and HMAC-SHA256 for lookup keys and the on-chain
 * `trackingHash`. The encryption key and each HMAC key are separate secrets.
 *
 * Node.js only. Import it from `@rekberin/shared/crypto`; the package root stays browser-safe.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

import { bytesToHex, type Hex } from 'viem';

const AES_ALGORITHM = 'aes-256-gcm';

export const AES_KEY_BYTES = 32;
export const AES_NONCE_BYTES = 12;
export const AES_TAG_BYTES = 16;

/** HMAC keys are random secrets of at least the SHA-256 output size. */
export const HMAC_MIN_KEY_BYTES = 32;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

type BinaryLike = Uint8Array | string;

function toBuffer(value: BinaryLike): Buffer {
  return typeof value === 'string'
    ? Buffer.from(value, 'utf8')
    : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
}

function assertAesKey(key: Uint8Array): void {
  if (key.length !== AES_KEY_BYTES) {
    throw new Error(`AES-256-GCM needs a ${String(AES_KEY_BYTES)}-byte key`);
  }
}

export interface KeyLength {
  /** Exact decoded length, e.g. 32 for ENCRYPTION_KEY. */
  bytes?: number;
  /** Minimum decoded length, e.g. 32 for the HMAC keys. */
  minBytes?: number;
}

/**
 * Decodes a base64 secret from the environment. Errors name the variable but never repeat its
 * value, so they are safe to log.
 */
export function decodeBase64Key(value: string, name: string, length: KeyLength = {}): Buffer {
  const trimmed = value.trim();
  if (!BASE64.test(trimmed) || trimmed.length % 4 !== 0) {
    throw new Error(`${name} must be base64`);
  }
  const key = Buffer.from(trimmed, 'base64');
  if (length.bytes !== undefined && key.length !== length.bytes) {
    throw new Error(`${name} must decode to exactly ${String(length.bytes)} bytes`);
  }
  if (length.minBytes !== undefined && key.length < length.minBytes) {
    throw new Error(`${name} must decode to at least ${String(length.minBytes)} bytes`);
  }
  return key;
}

/**
 * Encrypts with AES-256-GCM under a fresh random nonce. The result is `nonce || ciphertext || tag`,
 * the layout of the `*_enc` columns. Pass `aad` to bind the ciphertext to its place (for example
 * `users.email:<user id>`), so a value copied to another row no longer decrypts.
 */
export function encrypt(key: Uint8Array, plaintext: BinaryLike, aad?: BinaryLike): Buffer {
  assertAesKey(key);
  const nonce = randomBytes(AES_NONCE_BYTES);
  const cipher = createCipheriv(AES_ALGORITHM, key, nonce, { authTagLength: AES_TAG_BYTES });
  if (aad !== undefined) cipher.setAAD(toBuffer(aad));
  const ciphertext = Buffer.concat([cipher.update(toBuffer(plaintext)), cipher.final()]);
  return Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]);
}

/**
 * Decrypts `nonce || ciphertext || tag`. Throws when the key, the AAD or any byte of the payload
 * is wrong: GCM authenticates before anything is returned.
 */
export function decrypt(key: Uint8Array, payload: Uint8Array, aad?: BinaryLike): Buffer {
  assertAesKey(key);
  const bytes = toBuffer(payload);
  if (bytes.length < AES_NONCE_BYTES + AES_TAG_BYTES) {
    throw new Error('Ciphertext is too short');
  }
  const nonce = bytes.subarray(0, AES_NONCE_BYTES);
  const ciphertext = bytes.subarray(AES_NONCE_BYTES, bytes.length - AES_TAG_BYTES);
  const tag = bytes.subarray(bytes.length - AES_TAG_BYTES);
  const decipher = createDecipheriv(AES_ALGORITHM, key, nonce, { authTagLength: AES_TAG_BYTES });
  decipher.setAuthTag(tag);
  if (aad !== undefined) decipher.setAAD(toBuffer(aad));
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** {@link decrypt}, decoded as UTF-8. */
export function decryptString(key: Uint8Array, payload: Uint8Array, aad?: BinaryLike): string {
  return decrypt(key, payload, aad).toString('utf8');
}

export function hmacSha256(key: Uint8Array, data: BinaryLike): Buffer {
  return createHmac('sha256', key).update(toBuffer(data)).digest();
}

export function sha256(data: BinaryLike): Buffer {
  return createHash('sha256').update(toBuffer(data)).digest();
}

/**
 * The `trackingHash` sent to `markShipped` and stored in `shipments.tracking_hash`:
 * `HMAC-SHA256(TRACKING_HMAC_KEY, lower(courier) + ":" + upper(trim(trackingNumber)))`
 * (docs/02-ARSITEKTUR.md, "Konvensi data"). The same parcel always gives the same hash, so the
 * escrow can refuse a tracking number that another deal already used.
 */
export function trackingHash(key: Uint8Array, courierCode: string, trackingNumber: string): Hex {
  const message = `${courierCode.toLowerCase()}:${trackingNumber.trim().toUpperCase()}`;
  return bytesToHex(hmacSha256(key, message));
}

/**
 * AAD of `users.email_enc`: binds the ciphertext to its user, so an email copied to another row
 * no longer decrypts. Whoever writes the column and the notifier that reads it use this one string.
 */
export function emailAad(userId: string): string {
  return `users.email:${userId}`;
}

/**
 * AAD of `shipments.tracking_number_enc`: binds the encrypted tracking number to its deal. The API
 * that stores it and the oracle that reads it (phase 5) use this one string.
 */
export function trackingNumberAad(dealId: string): string {
  return `shipments.tracking_number:${dealId}`;
}

/** Lookup key for `users.email_hmac`: HMAC-SHA256 of the trimmed, lowercase email. */
export function emailHmac(key: Uint8Array, email: string): Buffer {
  return hmacSha256(key, email.trim().toLowerCase());
}

/** A random token for cookies and links, base64url without padding. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Compares two secrets in constant time; strings of different lengths are simply unequal. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}
