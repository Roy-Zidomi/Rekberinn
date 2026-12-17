import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createSiweMessage } from 'viem/siwe';
import { describe, expect, it } from 'vitest';

import { ApiError } from '../common/api-error.js';

import { checkSiweMessage, isSignedBy } from './siwe.js';

type MessageFields = Parameters<typeof createSiweMessage>[0];

const account = privateKeyToAccount(generatePrivateKey());
const NONCE = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const EXPECTED = {
  origin: 'http://localhost:3000',
  chainId: 31337,
  now: new Date('2026-12-17T10:00:00.000Z'),
};

function message(overrides: Partial<MessageFields> = {}): string {
  return createSiweMessage({
    address: account.address,
    chainId: 31337,
    domain: 'localhost:3000',
    nonce: NONCE,
    uri: 'http://localhost:3000',
    version: '1',
    issuedAt: new Date('2026-12-17T09:59:00.000Z'),
    statement: 'Masuk ke Rekberin',
    ...overrides,
  });
}

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof ApiError ? error.code : 'not an ApiError';
  }
  return undefined;
}

describe('checkSiweMessage', () => {
  it('returns the signer and nonce of a message for this site and chain', () => {
    expect(checkSiweMessage(message(), EXPECTED)).toEqual({
      address: account.address,
      walletAddress: account.address.toLowerCase(),
      nonce: NONCE,
    });
  });

  it('accepts a scheme that matches the web origin', () => {
    expect(codeOf(() => checkSiweMessage(message({ scheme: 'http' }), EXPECTED))).toBeUndefined();
  });

  it('rejects text that is not a complete EIP-4361 message', () => {
    const withoutIssuedAt = message()
      .split('\n')
      .filter((line) => !line.startsWith('Issued At:'))
      .join('\n');

    expect(codeOf(() => checkSiweMessage('Sign in to Rekberin', EXPECTED))).toBe(
      'SIWE_MESSAGE_INVALID',
    );
    expect(codeOf(() => checkSiweMessage(withoutIssuedAt, EXPECTED))).toBe('SIWE_MESSAGE_INVALID');
  });

  it.each<[string, Partial<MessageFields>]>([
    ['another domain', { domain: 'evil.example' }],
    ['a URI on another origin', { uri: 'https://evil.example/login' }],
    ['another chain', { chainId: 84532 }],
    ['an https scheme for an http site', { scheme: 'https' }],
    ['an expired message', { expirationTime: new Date('2026-12-17T09:59:30.000Z') }],
    ['a message that is not valid yet', { notBefore: new Date('2026-12-17T10:05:00.000Z') }],
  ])('rejects %s', (_label, overrides) => {
    expect(codeOf(() => checkSiweMessage(message(overrides), EXPECTED))).toBe(
      'SIWE_MESSAGE_REJECTED',
    );
  });
});

describe('isSignedBy', () => {
  it('accepts the signer of the exact message and nobody else', async () => {
    const text = message();
    const signature = await account.signMessage({ message: text });
    const other = privateKeyToAccount(generatePrivateKey());

    await expect(isSignedBy(account.address, text, signature)).resolves.toBe(true);
    await expect(isSignedBy(other.address, text, signature)).resolves.toBe(false);
    await expect(isSignedBy(account.address, `${text}\n`, signature)).resolves.toBe(false);
    await expect(isSignedBy(account.address, text, '0x1234')).resolves.toBe(false);
  });
});
