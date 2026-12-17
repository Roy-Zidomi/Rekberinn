import { addressSchema } from '@rekberin/shared';
import {
  AES_KEY_BYTES,
  decodeBase64Key,
  HMAC_MIN_KEY_BYTES,
  type KeyLength,
} from '@rekberin/shared/crypto';
import { z } from 'zod';

/** A base64 secret, decoded once at start-up. Errors name the variable but never its value. */
function base64Secret(name: string, length: KeyLength) {
  return z.string().transform((value, context) => {
    try {
      return decodeBase64Key(value, name, length);
    } catch (error) {
      context.addIssue({
        code: 'custom',
        message: error instanceof Error ? error.message : `${name} is invalid`,
      });
      return z.NEVER;
    }
  });
}

/** Environment of the API process. Grows with each feature; validated once at start-up. */
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Demo windows (minutes instead of days) and a 1-hour offer validity. */
  DEMO_MODE: z.stringbool().default(false),
  /** Port 3000 belongs to the web app. */
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  /** Origin of the web app: the only origin CORS lets in with credentials, and the SIWE domain. */
  WEB_ORIGIN: z
    .url()
    .default('http://localhost:3000')
    .transform((value) => new URL(value).origin),
  DATABASE_URL: z.string().min(1),
  /** Chain the escrow lives on: 31337 for Anvil, 84532 for Base Sepolia. */
  CHAIN_ID: z.coerce.number().int().positive(),
  /** The `Offer` domain's verifying contract. */
  ESCROW_ADDRESS: addressSchema,
  /** The one token deals are priced in. */
  MIDR_ADDRESS: addressSchema,
  /** S3-compatible storage: MinIO locally. Buckets are private; access is by presigned URL. */
  S3_ENDPOINT: z.url(),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET_MEDIA: z.string().min(3).default('rekberin-media'),
  /** Key for the CSRF tokens derived from session ids. */
  SESSION_SECRET: base64Secret('SESSION_SECRET', { minBytes: HMAC_MIN_KEY_BYTES }),
  /** AES-256-GCM key for personal data at rest, such as tracking numbers. */
  ENCRYPTION_KEY: base64Secret('ENCRYPTION_KEY', { bytes: AES_KEY_BYTES }),
  /** Key of `trackingHash`, the HMAC of courier and tracking number that goes on-chain. */
  TRACKING_HMAC_KEY: base64Secret('TRACKING_HMAC_KEY', { minBytes: HMAC_MIN_KEY_BYTES }),
});

export type Env = z.output<typeof envSchema>;

/** Injection token of the validated {@link Env}. */
export const ENV = Symbol('ENV');

/** Validates the environment; an invalid value stops the process before it serves anything. */
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}
