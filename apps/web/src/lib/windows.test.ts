import { describe, expect, it } from 'vitest';

import { splitWindow, windowBoundsText, windowSeconds } from './windows';

describe('windows', () => {
  it('shows a window in the largest unit that divides it', () => {
    expect(splitWindow(300)).toEqual({ amount: '5', unit: 'menit' });
    expect(splitWindow(7_200)).toEqual({ amount: '2', unit: 'jam' });
    expect(splitWindow(259_200)).toEqual({ amount: '3', unit: 'hari' });
    expect(splitWindow(5_400)).toEqual({ amount: '90', unit: 'menit' });
  });

  it('reads whole amounts only', () => {
    expect(windowSeconds({ amount: '5', unit: 'menit' })).toBe(300);
    expect(windowSeconds({ amount: ' 2 ', unit: 'hari' })).toBe(172_800);
    for (const amount of ['', '0', '1.5', '-1', 'dua', '1234567']) {
      expect(windowSeconds({ amount, unit: 'jam' }), amount).toBeNull();
    }
  });

  it('names the bounds', () => {
    expect(windowBoundsText(60, 2_592_000)).toBe('Antara 1 menit dan 30 hari');
  });
});
