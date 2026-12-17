import { addressSchema } from '@rekberin/shared';
import { decodeBase64Key, type KeyLength } from '@rekberin/shared/crypto';
import type { Hex } from 'viem';
import { z } from 'zod';

/** `.env.example` leaves values empty; an empty value means "not set", so defaults apply. */
function blankAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === '' ? undefined : value), schema);
}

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

/** A 32-byte private key as 0x-prefixed hex. Errors name the variable but never its value. */
function privateKey(name: string) {
  return z
    .string()
    .regex(/^0x[0-9a-fA-F]{64}$/, `${name} must be 32 bytes of 0x-prefixed hex`)
    .transform((value) => value as Hex);
}

/** Environment of the worker process; validated once at start-up. */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    /** Demo windows (minutes instead of days), e.g. a 3-minute evidence window. */
    DEMO_MODE: blankAsUnset(z.stringbool().default(false)),
    /** Origin of the web app; notifications link to its deal pages. */
    WEB_ORIGIN: blankAsUnset(
      z
        .url()
        .default('http://localhost:3000')
        .transform((value) => new URL(value).origin),
    ),
    DATABASE_URL: z.string().min(1),
    /** 31337 for Anvil, 84532 for Base Sepolia. */
    CHAIN_ID: z.coerce.number().int().positive(),
    RPC_URL: z.url(),
    ESCROW_ADDRESS: addressSchema,
    /** Block of the escrow deployment, where the indexer starts on an empty database. */
    ESCROW_START_BLOCK: blankAsUnset(z.coerce.bigint().nonnegative().default(0n)),
    /** Blocks on top of a block before the indexer reads it and the relayer trusts a receipt. */
    CONFIRMATIONS: blankAsUnset(z.coerce.number().int().min(0).max(64).default(1)),
    /** Pays the gas of every outgoing transaction; holds no deal funds. */
    RELAYER_PRIVATE_KEY: privateKey('RELAYER_PRIVATE_KEY'),
    /** Signs delivery attestations and holds ORACLE_ROLE. Without it, shipments are not tracked. */
    ORACLE_PRIVATE_KEY: blankAsUnset(privateKey('ORACLE_PRIVATE_KEY').optional()),
    /** Where the oracle asks about parcels: `mock` knows the DEMO- resi, `binderbyte` is real. */
    COURIER_PROVIDER: blankAsUnset(z.enum(['mock', 'binderbyte']).default('mock')),
    /** API key of the courier provider; `binderbyte` needs one. */
    COURIER_API_KEY: blankAsUnset(z.string().min(1).optional()),
    /** Decrypts users' emails for the notifier and tracking numbers for the oracle. */
    ENCRYPTION_KEY: blankAsUnset(base64Secret('ENCRYPTION_KEY', { bytes: 32 }).optional()),
    /** Mailpit locally: smtp://localhost:1025. */
    SMTP_URL: blankAsUnset(z.url().optional()),
    SMTP_FROM: blankAsUnset(z.string().min(3).default('Rekberin <noreply@rekberin.local>')),
  })
  .superRefine((env, context) => {
    if (env.ORACLE_PRIVATE_KEY === undefined) return;
    if (env.ENCRYPTION_KEY === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['ENCRYPTION_KEY'],
        message: 'ENCRYPTION_KEY is required with ORACLE_PRIVATE_KEY: the oracle decrypts resi',
      });
    }
    if (env.COURIER_PROVIDER === 'binderbyte' && env.COURIER_API_KEY === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['COURIER_API_KEY'],
        message: 'COURIER_API_KEY is required with COURIER_PROVIDER=binderbyte',
      });
    }
  });

export type Env = z.output<typeof envSchema>;

/** Validates the environment once at start-up; an invalid value stops the process early. */
export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}
