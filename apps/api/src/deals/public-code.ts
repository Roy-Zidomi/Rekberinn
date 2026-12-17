import { randomInt } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const LENGTH = 8;

/** The `public_code` format: 8 characters `[A-Z0-9]`, as in `/d/{kode}`. */
export const PUBLIC_CODE = /^[A-Z0-9]{8}$/;

/** A random public code from a CSPRNG (docs/02-ARSITEKTUR.md, "Konvensi data"). */
export function generatePublicCode(): string {
  let code = '';
  for (let index = 0; index < LENGTH; index += 1) {
    code += ALPHABET.charAt(randomInt(ALPHABET.length));
  }
  return code;
}
