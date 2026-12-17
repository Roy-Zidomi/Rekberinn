/**
 * Display of mIDR amounts. Amounts stay integer base units everywhere (CLAUDE.md, rule 3); this
 * is the one place that turns them into rupiah text, for the web app and the notifier alike.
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
