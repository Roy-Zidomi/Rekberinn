import { describe, expect, it } from 'vitest';

import { formatRupiah, groupRupiahDigits, parseRupiah } from './money.js';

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

describe('parseRupiah', () => {
  it('reads typed whole rupiah into base units', () => {
    expect(parseRupiah('6500000')).toBe(650_000_000n);
    expect(parseRupiah('6.500.000')).toBe(650_000_000n);
    expect(parseRupiah('Rp6.500.000')).toBe(650_000_000n);
    expect(parseRupiah(' rp 10.000 ')).toBe(1_000_000n);
    expect(parseRupiah('0')).toBe(0n);
  });

  it('returns null for anything else', () => {
    for (const bad of ['', 'Rp', '6.500.00', '6,500,000', '10.000,50', '-5000', '1e6', '65OO']) {
      expect(parseRupiah(bad), bad).toBeNull();
    }
  });

  it('round-trips with formatRupiah', () => {
    const units = parseRupiah('1.234.567');
    expect(units).toBe(123_456_700n);
    expect(formatRupiah(units ?? 0n)).toBe('Rp1.234.567');
  });
});

describe('groupRupiahDigits', () => {
  it('groups the digits a person typed', () => {
    expect(groupRupiahDigits('6500000')).toBe('6.500.000');
    expect(groupRupiahDigits('6.5000.00')).toBe('6.500.000');
    expect(groupRupiahDigits('Rp 012a34')).toBe('1.234');
    expect(groupRupiahDigits('abc')).toBe('');
    expect(groupRupiahDigits('000')).toBe('0');
  });
});
