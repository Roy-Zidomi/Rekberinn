import { describe, expect, it } from 'vitest';

import { formatBps, formatCountdown, formatDuration, shortAddress } from './format';

describe('formatDuration', () => {
  it('names windows in at most two units', () => {
    expect(formatDuration(300)).toBe('5 menit');
    expect(formatDuration(3_600)).toBe('1 jam');
    expect(formatDuration(5_400)).toBe('1 jam 30 menit');
    expect(formatDuration(259_200)).toBe('3 hari');
    expect(formatDuration(90_061)).toBe('1 hari 1 jam');
    expect(formatDuration(45)).toBe('45 detik');
    expect(formatDuration(0)).toBe('0 detik');
  });
});

describe('formatCountdown', () => {
  it('counts minutes and seconds within the hour, then hours and days', () => {
    expect(formatCountdown(245)).toBe('4:05');
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(-5)).toBe('0:00');
    expect(formatCountdown(4_320)).toBe('1 jam 12 mnt');
    expect(formatCountdown(183_600)).toBe('2 hari 3 jam');
  });
});

describe('shortAddress', () => {
  it('keeps the start and the end of an address', () => {
    expect(shortAddress('0x8f3c2b1a00000000000000000000000000a21d')).toBe('0x8f3c…a21d');
  });
});

describe('formatBps', () => {
  it('writes basis points as an Indonesian percentage', () => {
    expect(formatBps(100)).toBe('1%');
    expect(formatBps(150)).toBe('1,5%');
    expect(formatBps(0)).toBe('0%');
  });
});
