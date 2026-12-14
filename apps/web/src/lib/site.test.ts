import { describe, expect, it } from 'vitest';

import { site } from '@/lib/site';

describe('site', () => {
  it('declares the Indonesian locale used by the root layout', () => {
    expect(site.locale).toBe('id');
    expect(site.name).toBe('Rekberin');
  });
});
