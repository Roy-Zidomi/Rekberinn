import { describe, expect, it } from 'vitest';

import { generatePublicCode, PUBLIC_CODE } from './public-code.js';

describe('generatePublicCode', () => {
  it('makes 8-character codes from A-Z and 0-9', () => {
    const codes = Array.from({ length: 500 }, generatePublicCode);

    for (const code of codes) expect(code).toMatch(PUBLIC_CODE);
    // 36^8 codes: 500 draws repeat with a probability of about 4e-8.
    expect(new Set(codes).size).toBe(codes.length);
    // Every symbol shows up across 4,000 characters, so none of the alphabet is skipped.
    expect(new Set(codes.join('')).size).toBe(36);
  });
});
