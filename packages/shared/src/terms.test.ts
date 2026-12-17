import { describe, expect, it } from 'vitest';

import { canonicalJson, hashCanonicalJson } from './jcs.js';
import { buildTerms, canonicalTerms, hashTerms } from './terms.js';

describe('canonicalJson (RFC 8785)', () => {
  it('sorts keys, drops whitespace and keeps non-ASCII text as UTF-8', () => {
    expect(canonicalJson({ b: 'é😀', a: [3, 1], n: 1.0, z: null, t: true })).toBe(
      '{"a":[3,1],"b":"é😀","n":1,"t":true,"z":null}',
    );
  });

  it('refuses values JSON cannot carry, such as bigint money', () => {
    expect(() => canonicalJson(undefined)).toThrow('no JSON representation');
    expect(() => canonicalJson({ amount: 1n })).toThrow();
  });

  it('hashes the UTF-8 bytes of the canonical text with keccak256', () => {
    // cast keccak 0x7b2261223a317d, the bytes of {"a":1}
    expect(hashCanonicalJson({ a: 1 })).toBe(
      '0x25e7c2a96531eb50246780c1f25742e489bf55210e26981dc02992bb585feb97',
    );
  });
});

describe('deal terms', () => {
  const description = 'Mulus, baterai 89%.\nLengkap "dus" & charger — café \u{1F600}';
  const terms = buildTerms({
    title: 'iPhone 13 128GB',
    description,
    category: 'gadget',
    photos: [
      { position: 1, sha256: `0x${'BB'.repeat(32)}`, mimeType: 'image/png' },
      { position: 0, sha256: `0x${'aa'.repeat(32)}`, mimeType: 'image/jpeg' },
    ],
  });

  it('orders photos by position and lowercases their hashes', () => {
    expect(terms).toEqual({
      version: 1,
      title: 'iPhone 13 128GB',
      description,
      category: 'gadget',
      photos: [
        { position: 0, sha256: `0x${'aa'.repeat(32)}`, mimeType: 'image/jpeg' },
        { position: 1, sha256: `0x${'bb'.repeat(32)}`, mimeType: 'image/png' },
      ],
    });
  });

  // The expected text was produced with Python's json module (sorted keys, compact separators,
  // ensure_ascii=False) and the hash with `cast keccak` over its UTF-8 bytes.
  it('canonicalises and hashes to the independently computed termsHash', () => {
    expect(canonicalTerms(terms)).toBe(
      '{"category":"gadget","description":"Mulus, baterai 89%.\\nLengkap \\"dus\\" & charger — café \u{1F600}",' +
        `"photos":[{"mimeType":"image/jpeg","position":0,"sha256":"0x${'aa'.repeat(32)}"},` +
        `{"mimeType":"image/png","position":1,"sha256":"0x${'bb'.repeat(32)}"}],` +
        '"title":"iPhone 13 128GB","version":1}',
    );
    expect(hashTerms(terms)).toBe(
      '0xff339381cda63451a5d4ee9d0385b987fcc22c605f5ed66c5eb851c55b84c9b4',
    );
  });

  it('changes the hash when any photo changes', () => {
    const other = buildTerms({
      ...terms,
      photos: [{ position: 0, sha256: `0x${'ab'.repeat(32)}`, mimeType: 'image/jpeg' }],
    });

    expect(hashTerms(other)).not.toBe(hashTerms(terms));
  });
});
