import { describe, expect, it } from 'vitest';

import { parseEnv } from './env.js';

const SECRET = Buffer.alloc(32, 2);
const REQUIRED = {
  DATABASE_URL: 'postgres://x',
  CHAIN_ID: '31337',
  SESSION_SECRET: SECRET.toString('base64'),
  ESCROW_ADDRESS: '0xE7f1725E7734CE288F8367e1Bb143E90bb3F0512',
  MIDR_ADDRESS: '0x5fbdb2315678afecb367f032d93f642f64180aa3',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_ACCESS_KEY: 'key',
  S3_SECRET_KEY: 'secret',
};

function errorMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('Expected an error');
}

describe('parseEnv', () => {
  it('applies defaults, normalises the web origin and decodes the session secret', () => {
    const env = parseEnv({ ...REQUIRED, WEB_ORIGIN: 'http://localhost:3000/' });

    expect(env).toMatchObject({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      API_PORT: 4000,
      WEB_ORIGIN: 'http://localhost:3000',
      CHAIN_ID: 31337,
      DEMO_MODE: false,
      ESCROW_ADDRESS: '0xe7f1725e7734ce288f8367e1bb143e90bb3f0512',
      S3_BUCKET_MEDIA: 'rekberin-media',
    });
    expect(env.SESSION_SECRET.equals(SECRET)).toBe(true);
  });

  it('stops on a missing or invalid value', () => {
    expect(() => parseEnv({})).toThrow('DATABASE_URL');
    expect(() => parseEnv({ ...REQUIRED, API_PORT: 'eighty' })).toThrow('API_PORT');
    expect(() => parseEnv({ ...REQUIRED, CHAIN_ID: '0' })).toThrow('CHAIN_ID');
    expect(() => parseEnv({ ...REQUIRED, MIDR_ADDRESS: '0x1234' })).toThrow('MIDR_ADDRESS');
    expect(() => parseEnv({ ...REQUIRED, DEMO_MODE: 'maybe' })).toThrow('DEMO_MODE');
    expect(parseEnv({ ...REQUIRED, DEMO_MODE: 'true' }).DEMO_MODE).toBe(true);
  });

  it('names a weak or malformed secret without repeating it', () => {
    const short = Buffer.alloc(16, 3).toString('base64');
    const weak = errorMessage(() => parseEnv({ ...REQUIRED, SESSION_SECRET: short }));

    expect(weak).toContain('SESSION_SECRET must decode to at least 32 bytes');
    expect(weak).not.toContain(short);
    expect(errorMessage(() => parseEnv({ ...REQUIRED, SESSION_SECRET: 'not base64!' }))).toContain(
      'SESSION_SECRET must be base64',
    );
  });
});
