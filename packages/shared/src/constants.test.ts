import { describe, expect, it } from 'vitest';

import {
  BPS,
  CHAIN_IDS,
  MAX_FEE_BPS,
  MIDR_DECIMALS,
  MIDR_UNITS_PER_RUPIAH,
  WASIT_BPS_STEP,
} from './index.js';

describe('constants', () => {
  it('keeps the fee cap at 5% of the basis-point denominator', () => {
    expect(MAX_FEE_BPS / BPS).toBe(0.05);
  });

  it('lets Wasit rule in exactly five steps from 0% to 100%', () => {
    expect(BPS % WASIT_BPS_STEP).toBe(0);
    expect(BPS / WASIT_BPS_STEP + 1).toBe(5);
  });

  it('derives the rupiah unit from the token decimals', () => {
    expect(MIDR_UNITS_PER_RUPIAH).toBe(10n ** BigInt(MIDR_DECIMALS));
  });

  it('knows the two supported chains', () => {
    expect(CHAIN_IDS).toEqual({ anvil: 31337, baseSepolia: 84532 });
  });
});
