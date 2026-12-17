import { describe, expect, it } from 'vitest';

import {
  AES_NONCE_BYTES,
  AES_TAG_BYTES,
  decodeBase64Key,
  decrypt,
  decryptString,
  emailAad,
  emailHmac,
  encrypt,
  hmacSha256,
  randomToken,
  safeEqual,
  sha256,
  trackingHash,
  trackingNumberAad,
} from './crypto.js';

// 0x00, 0x01, ..., 0x1f. The expected HMACs below were computed with Python's hmac module.
const KEY_B64 = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
const key = decodeBase64Key(KEY_B64, 'TEST_KEY', { bytes: 32 });

describe('decodeBase64Key', () => {
  it('decodes a 32-byte key', () => {
    expect(key).toEqual(Buffer.from(Array.from({ length: 32 }, (_, i) => i)));
  });

  it('rejects other lengths and non-base64 without echoing the value', () => {
    const short = Buffer.alloc(16, 7).toString('base64');
    expect(() => decodeBase64Key(short, 'ENCRYPTION_KEY', { bytes: 32 })).toThrow(
      'ENCRYPTION_KEY must decode to exactly 32 bytes',
    );
    expect(() => decodeBase64Key(short, 'EMAIL_HMAC_KEY', { minBytes: 32 })).toThrow(
      'EMAIL_HMAC_KEY must decode to at least 32 bytes',
    );
    for (const bad of ['not base64!', 'abc', '']) {
      try {
        decodeBase64Key(bad, 'SESSION_SECRET');
        expect.unreachable();
      } catch (error) {
        expect(String(error)).toContain('SESSION_SECRET must be base64');
        if (bad !== '') expect(String(error)).not.toContain(bad);
      }
    }
  });
});

describe('AES-256-GCM', () => {
  it('matches test case 16 of the GCM specification', () => {
    // McGrew and Viega, "The Galois/Counter Mode of Operation": AES-256 with a 96-bit IV and AAD.
    const specKey = Buffer.from(
      'feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308',
      'hex',
    );
    const payload = Buffer.from(
      'cafebabefacedbaddecaf888' +
        '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa' +
        '8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662' +
        '76fc6ece0f4e1768cddf8853bb2d551b',
      'hex',
    );
    const aad = Buffer.from('feedfacedeadbeeffeedfacedeadbeefabaddad2', 'hex');

    expect(decrypt(specKey, payload, aad).toString('hex')).toBe(
      'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72' +
        '1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39',
    );
  });

  it('round-trips text and bytes as nonce || ciphertext || tag', () => {
    const resi = 'JNE-1234567890';
    const payload = encrypt(key, resi);

    expect(payload.length).toBe(AES_NONCE_BYTES + Buffer.byteLength(resi) + AES_TAG_BYTES);
    expect(decryptString(key, payload)).toBe(resi);
    expect(decryptString(key, encrypt(key, ''))).toBe('');
    expect(decrypt(key, encrypt(key, Uint8Array.of(0, 255, 1)))).toEqual(Buffer.of(0, 255, 1));
  });

  it('uses a fresh nonce for every message', () => {
    const first = encrypt(key, 'same text');
    const second = encrypt(key, 'same text');

    expect(first.subarray(0, AES_NONCE_BYTES)).not.toEqual(second.subarray(0, AES_NONCE_BYTES));
    expect(first).not.toEqual(second);
  });

  it('rejects any changed byte, a wrong key and a wrong AAD', () => {
    const payload = encrypt(key, '+62 812 0000 0000', 'users.phone:1');
    for (const index of [0, AES_NONCE_BYTES, payload.length - 1]) {
      const tampered = Buffer.from(payload);
      tampered[index] = (tampered[index] ?? 0) ^ 1;
      expect(() => decrypt(key, tampered, 'users.phone:1')).toThrow();
    }
    expect(() => decrypt(Buffer.alloc(32, 9), payload, 'users.phone:1')).toThrow();
    expect(() => decrypt(key, payload, 'users.phone:2')).toThrow();
    expect(() => decrypt(key, payload)).toThrow();
    expect(decryptString(key, payload, 'users.phone:1')).toBe('+62 812 0000 0000');
  });

  it('refuses keys that are not 32 bytes and truncated payloads', () => {
    expect(() => encrypt(Buffer.alloc(16), 'x')).toThrow('32-byte key');
    expect(() => decrypt(key, Buffer.alloc(AES_NONCE_BYTES + AES_TAG_BYTES - 1))).toThrow(
      'too short',
    );
  });
});

describe('HMAC-SHA256', () => {
  it('matches RFC 4231 test case 2', () => {
    expect(hmacSha256(Buffer.from('Jefe'), 'what do ya want for nothing?').toString('hex')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('hashes tracking numbers as lower(courier):upper(trim(resi))', () => {
    const expected = '0x86f44e7656a648bad68ce14c128fe93961f1c64169b559a0709dc60cca621a81';

    expect(trackingHash(key, 'jne', 'DEMO-OK-123')).toBe(expected);
    expect(trackingHash(key, 'JNE', '  demo-ok-123\n')).toBe(expected);
    expect(trackingHash(key, 'jnt', 'DEMO-OK-123')).not.toBe(expected);
  });

  it('hashes emails trimmed and lowercase', () => {
    const expected = 'ce0ea2d6ac951dbe1e99ed0a2c27c575982e0e22196302fe13eb2d08e37c5510';

    expect(emailHmac(key, 'rina@example.com').toString('hex')).toBe(expected);
    expect(emailHmac(key, '  Rina@Example.COM ').toString('hex')).toBe(expected);
  });

  it('binds an encrypted email to its user', () => {
    const payload = encrypt(key, 'rina@example.com', emailAad('user-1'));
    expect(emailAad('user-1')).toBe('users.email:user-1');
    expect(decryptString(key, payload, emailAad('user-1'))).toBe('rina@example.com');
    expect(() => decryptString(key, payload, emailAad('user-2'))).toThrow();
  });

  it('binds an encrypted tracking number to its deal', () => {
    const payload = encrypt(key, 'JX1234567890', trackingNumberAad('deal-1'));
    expect(trackingNumberAad('deal-1')).toBe('shipments.tracking_number:deal-1');
    expect(decryptString(key, payload, trackingNumberAad('deal-1'))).toBe('JX1234567890');
    expect(() => decryptString(key, payload, trackingNumberAad('deal-2'))).toThrow();
  });

  it('computes SHA-256', () => {
    expect(sha256('abc').toString('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('tokens', () => {
  it('generates base64url tokens of the requested size', () => {
    const token = randomToken();

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(randomToken()).not.toBe(token);
  });

  it('compares secrets safely', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
