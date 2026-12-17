/**
 * Hashes are `0x` hex in the API and `bytea` in the database (docs/02-ARSITEKTUR.md, "Konvensi
 * data"). These convert between the two at the database boundary.
 */
export type HexString = `0x${string}`;

const EVEN_HEX = /^0x(?:[0-9a-fA-F]{2})*$/;

/** `0x`-prefixed hex to the bytes stored in a `bytea` column. */
export function hexToBytes(hex: string): Buffer {
  if (!EVEN_HEX.test(hex)) {
    throw new Error('Expected 0x-prefixed hex with an even number of digits');
  }
  return Buffer.from(hex.slice(2), 'hex');
}

/** Bytes read from a `bytea` column to lowercase `0x` hex. */
export function bytesToHex(bytes: Uint8Array): HexString {
  return `0x${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex')}`;
}
