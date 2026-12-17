import { describe, expect, it } from 'vitest';

import { formatRupiah } from './money.js';

describe('formatRupiah', () => {
  it('formats whole rupiah with dots between thousands', () => {
    expect(formatRupiah(650_000_000n)).toBe('Rp6.500.000');
    expect(formatRupiah(1_000_000n)).toBe('Rp10.000');
    expect(formatRupiah(100_000n)).toBe('Rp1.000');
    expect(formatRupiah(99_900n)).toBe('Rp999');
    expect(formatRupiah(100n)).toBe('Rp1');
    expect(formatRupiah(0n)).toBe('Rp0');
  });

  it('shows sen after a comma only when there are some', () => {
    expect(formatRupiah(1_000_005n)).toBe('Rp10.000,05');
    expect(formatRupiah(10_050n)).toBe('Rp100,50');
    expect(formatRupiah(7n)).toBe('Rp0,07');
  });

  it('accepts the decimal strings of the API, even beyond Number.MAX_SAFE_INTEGER', () => {
    expect(formatRupiah('5000000000')).toBe('Rp50.000.000');
    expect(formatRupiah('123456789012345678901')).toBe('Rp1.234.567.890.123.456.789,01');
  });

  it('refuses negative amounts and strings that are not base units', () => {
    expect(() => formatRupiah(-1n)).toThrow(RangeError);
    for (const bad of ['', '-100', '1.5', '1e6', ' 100', '0x10']) {
      expect(() => formatRupiah(bad), bad).toThrow(RangeError);
    }
  });
});
