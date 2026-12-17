import { describe, expect, it } from 'vitest';

import { readCookie } from './cookies.js';

describe('readCookie', () => {
  it('finds one cookie among others', () => {
    expect(readCookie('theme=dark; rekberin_session=abc; lang=id', 'rekberin_session')).toBe('abc');
  });

  it('returns undefined without a header or a matching cookie', () => {
    expect(readCookie(undefined, 'rekberin_session')).toBeUndefined();
    expect(readCookie('theme=dark; flag', 'rekberin_session')).toBeUndefined();
  });

  it('matches whole names only', () => {
    expect(readCookie('xrekberin_session=evil', 'rekberin_session')).toBeUndefined();
  });

  it('keeps equals signs inside the value', () => {
    expect(readCookie('token=a=b', 'token')).toBe('a=b');
  });
});
