import { describe, expect, it } from 'vitest';

import { bytesToHex, hexToBytes } from './codec.js';
import { databaseUrl, upSection } from './testing.js';

describe('hex and bytea', () => {
  it('round-trips and always returns lowercase hex', () => {
    const hash = `0x${'Ab'.repeat(32)}`;

    expect(hexToBytes(hash)).toHaveLength(32);
    expect(bytesToHex(hexToBytes(hash))).toBe(hash.toLowerCase());
    expect(bytesToHex(new Uint8Array())).toBe('0x');
  });

  it('respects the offset of a view into a larger buffer', () => {
    const buffer = Buffer.from('00112233', 'hex');

    expect(bytesToHex(buffer.subarray(1, 3))).toBe('0x1122');
  });

  it('rejects odd-length or unprefixed hex', () => {
    expect(() => hexToBytes('0xabc')).toThrow('even number of digits');
    expect(() => hexToBytes('abcd')).toThrow();
    expect(() => hexToBytes('0xzz')).toThrow();
  });
});

describe('test database helpers', () => {
  it('takes only the up section of a dbmate migration', () => {
    const migration = '-- migrate:up\nCREATE TABLE a ();\n\n-- migrate:down\nDROP TABLE a;\n';

    expect(upSection(migration).trim()).toBe('CREATE TABLE a ();');
    expect(() => upSection('CREATE TABLE a ();')).toThrow('-- migrate:up');
  });

  it('switches the database and keeps the connection options', () => {
    expect(
      databaseUrl('postgres://u:p@localhost:5435/rekberin?sslmode=disable', 'rekberin_test_api'),
    ).toBe('postgres://u:p@localhost:5435/rekberin_test_api?sslmode=disable');
  });
});
