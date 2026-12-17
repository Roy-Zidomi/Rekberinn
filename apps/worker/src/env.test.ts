import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { parseEnv } from './env.js';

// Made up at run time, so no key is written down.
const relayerKey = `0x${randomBytes(32).toString('hex')}`;
const oracleKey = `0x${randomBytes(32).toString('hex')}`;
const encryptionKey = randomBytes(32).toString('base64');

const REQUIRED = {
  DATABASE_URL: 'postgres://rekberin:rekberin@localhost:5432/rekberin',
  CHAIN_ID: '31337',
  RPC_URL: 'http://localhost:8545',
  ESCROW_ADDRESS: '0xE7F1725E7734CE288F8367E1BB143E90BB3F0512',
  RELAYER_PRIVATE_KEY: relayerKey,
};

describe('parseEnv', () => {
  it('applies the documented defaults', () => {
    expect(parseEnv(REQUIRED)).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      DEMO_MODE: false,
      WEB_ORIGIN: 'http://localhost:3000',
      DATABASE_URL: REQUIRED.DATABASE_URL,
      CHAIN_ID: 31_337,
      RPC_URL: REQUIRED.RPC_URL,
      ESCROW_ADDRESS: '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512',
      ESCROW_START_BLOCK: 0n,
      CONFIRMATIONS: 1,
      RELAYER_PRIVATE_KEY: relayerKey,
      COURIER_PROVIDER: 'mock',
      SMTP_FROM: 'Rekberin <noreply@rekberin.local>',
    });
  });

  it('treats empty values as unset, as .env.example leaves them', () => {
    const env = parseEnv({
      ...REQUIRED,
      DEMO_MODE: '',
      CONFIRMATIONS: '',
      ESCROW_START_BLOCK: '',
      ENCRYPTION_KEY: '',
      SMTP_URL: '',
      ORACLE_PRIVATE_KEY: '',
      COURIER_PROVIDER: '',
      COURIER_API_KEY: '',
    });
    expect(env).toMatchObject({ DEMO_MODE: false, CONFIRMATIONS: 1, ESCROW_START_BLOCK: 0n });
    expect(env.ENCRYPTION_KEY).toBeUndefined();
    expect(env.SMTP_URL).toBeUndefined();
    expect(env.ORACLE_PRIVATE_KEY).toBeUndefined();
    expect(env.COURIER_PROVIDER).toBe('mock');
  });

  it('reads the oracle settings', () => {
    const env = parseEnv({
      ...REQUIRED,
      ORACLE_PRIVATE_KEY: oracleKey,
      ENCRYPTION_KEY: encryptionKey,
      COURIER_PROVIDER: 'binderbyte',
      COURIER_API_KEY: 'courier-key',
    });
    expect(env).toMatchObject({
      ORACLE_PRIVATE_KEY: oracleKey,
      COURIER_PROVIDER: 'binderbyte',
      COURIER_API_KEY: 'courier-key',
    });
  });

  it('needs the encryption key with an oracle key, and an API key for Binderbyte', () => {
    const error = (() => {
      try {
        parseEnv({ ...REQUIRED, ORACLE_PRIVATE_KEY: oracleKey, COURIER_PROVIDER: 'binderbyte' });
      } catch (caught) {
        return caught as Error;
      }
      throw new Error('Expected parseEnv to fail');
    })();
    expect(error.message).toMatch(/ENCRYPTION_KEY is required with ORACLE_PRIVATE_KEY/);
    expect(error.message).toMatch(/COURIER_API_KEY is required with COURIER_PROVIDER=binderbyte/);
    expect(error.message).not.toContain(oracleKey);
    expect(() => parseEnv({ ...REQUIRED, COURIER_PROVIDER: 'fedex' })).toThrow(/COURIER_PROVIDER/);
    // Without an oracle key nothing is tracked, so neither is needed.
    expect(
      parseEnv({ ...REQUIRED, COURIER_PROVIDER: 'binderbyte' }).COURIER_API_KEY,
    ).toBeUndefined();
  });

  it('reads the chain, email and demo settings', () => {
    const env = parseEnv({
      ...REQUIRED,
      DEMO_MODE: 'true',
      CONFIRMATIONS: '3',
      ESCROW_START_BLOCK: '123456',
      ENCRYPTION_KEY: encryptionKey,
      SMTP_URL: 'smtp://localhost:1025',
      WEB_ORIGIN: 'https://rekberin.example/path',
    });
    expect(env).toMatchObject({
      DEMO_MODE: true,
      CONFIRMATIONS: 3,
      ESCROW_START_BLOCK: 123_456n,
      SMTP_URL: 'smtp://localhost:1025',
      WEB_ORIGIN: 'https://rekberin.example',
    });
    expect(env.ENCRYPTION_KEY).toHaveLength(32);
  });

  it('rejects bad values without repeating secrets', () => {
    expect(() => parseEnv({ ...REQUIRED, LOG_LEVEL: 'loud' })).toThrow(/Invalid environment/);
    expect(() => parseEnv({ ...REQUIRED, ESCROW_ADDRESS: '0x1234' })).toThrow(/ESCROW_ADDRESS/);

    const shortKey = relayerKey.slice(0, 40);
    const error = (() => {
      try {
        parseEnv({ ...REQUIRED, RELAYER_PRIVATE_KEY: shortKey, ENCRYPTION_KEY: 'c2hvcnQ=' });
      } catch (caught) {
        return caught as Error;
      }
      throw new Error('Expected parseEnv to fail');
    })();
    expect(error.message).toMatch(/RELAYER_PRIVATE_KEY must be 32 bytes/);
    expect(error.message).toMatch(/ENCRYPTION_KEY must decode to exactly 32 bytes/);
    expect(error.message).not.toContain(shortKey);
    expect(error.message).not.toContain('c2hvcnQ=');
  });

  it('requires the chain settings', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL[\s\S]*RELAYER_PRIVATE_KEY/);
  });
});
