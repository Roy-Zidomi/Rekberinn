import { describe, expect, it } from 'vitest';

import { parseEnv } from './env.js';

const SECRET = Buffer.alloc(32, 2);
const REQUIRED = {
  DATABASE_URL: 'postgres://x',
  CHAIN_ID: '31337',
  SESSION_SECRET: SECRET.toString('base64'),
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
    });
    expect(env.SESSION_SECRET.equals(SECRET)).toBe(true);
  });

  it('stops on a missing or invalid value', () => {
    expect(() => parseEnv({})).toThrow('DATABASE_URL');
    expect(() => parseEnv({ ...REQUIRED, API_PORT: 'eighty' })).toThrow('API_PORT');
    expect(() => parseEnv({ ...REQUIRED, CHAIN_ID: '0' })).toThrow('CHAIN_ID');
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
