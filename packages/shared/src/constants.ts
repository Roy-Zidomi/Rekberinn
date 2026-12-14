/**
 * Constants that are fixed by the specification (docs/01-PRD.md, docs/02-ARSITEKTUR.md,
 * docs/03-DESAIN-KONTRAK.md) and shared by every TypeScript component.
 */

/** Basis points denominator (100%). Mirrors RekberinTypes.BPS. */
export const BPS = 10_000;

/** Hard cap of the platform fee, in basis points (5%). Mirrors RekberinTypes.MAX_FEE_BPS. */
export const MAX_FEE_BPS = 500;

/** Wasit may only rule in steps of 25%. Mirrors RekberinTypes.WASIT_BPS_STEP. */
export const WASIT_BPS_STEP = 2_500;

/** mIDR has two decimals, so Rp1 equals 100 base units. */
export const MIDR_DECIMALS = 2;

/** Base units per rupiah. Kept as bigint: money is never a float or a `number`. */
export const MIDR_UNITS_PER_RUPIAH = 100n;

export const CHAIN_IDS = {
  anvil: 31337,
  baseSepolia: 84532,
} as const;

export type SupportedChainId = (typeof CHAIN_IDS)[keyof typeof CHAIN_IDS];
