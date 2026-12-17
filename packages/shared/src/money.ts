/**
 * Rupiah text for mIDR amounts. Amounts stay integer base units everywhere (CLAUDE.md, rule 3);
 * this is the one place that converts between them and rupiah, both ways, for the web app and the
 * notifier alike.
 */
import { MIDR_UNITS_PER_RUPIAH } from './constants.js';

const DECIMAL_INTEGER = /^\d+$/;

/** Groups the digits of a non-negative integer by thousands with dots: 6500000 -> 6.500.000. */
function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * Formats base units as rupiah, Indonesian style: `Rp6.500.000`, or `Rp10.000,05` when the
 * amount has sen (a fee or a split can leave some). Takes a bigint or the decimal string the API
 * returns; negative amounts never occur and are refused.
 */
export function formatRupiah(units: bigint | string): string {
  let value: bigint;
  if (typeof units === 'bigint') {
    value = units;
  } else {
    if (!DECIMAL_INTEGER.test(units)) {
      throw new RangeError('Expected base units as a decimal integer string');
    }
    value = BigInt(units);
  }
  if (value < 0n) throw new RangeError('Amounts are never negative');

  const rupiah = groupThousands((value / MIDR_UNITS_PER_RUPIAH).toString());
  const sen = value % MIDR_UNITS_PER_RUPIAH;
  return sen === 0n ? `Rp${rupiah}` : `Rp${rupiah},${sen.toString().padStart(2, '0')}`;
}

/** Whole rupiah as people type them: `6500000`, `6.500.000` or `Rp 6.500.000`. */
const RUPIAH_INPUT = /^\s*(?:rp\.?\s*)?(\d{1,3}(?:\.\d{3})+|\d+)\s*$/i;

/**
 * Reads a whole-rupiah amount a person typed, such as a price, and returns it in base units:
 * `6.500.000` -> 650000000n. Returns null when the text is not such an amount.
 */
export function parseRupiah(text: string): bigint | null {
  const digits = RUPIAH_INPUT.exec(text)?.[1];
  if (digits === undefined) return null;
  return BigInt(digits.replaceAll('.', '')) * MIDR_UNITS_PER_RUPIAH;
}

/**
 * Keeps the digits of what a person typed and groups them as a price field shows them:
 * `6500000` -> `6.500.000`. Text without digits gives an empty string.
 */
export function groupRupiahDigits(text: string): string {
  const digits = text.replace(/\D/g, '').replace(/^0+(?=\d)/, '');
  return groupThousands(digits);
}
