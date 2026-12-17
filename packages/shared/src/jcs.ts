import canonicalize from 'canonicalize';
import { keccak256, stringToBytes, type Hex } from 'viem';

/**
 * RFC 8785 (JCS) canonical JSON: sorted keys, no whitespace, ECMAScript number and string
 * serialisation. Python produces the same text with the `rfc8785` package.
 *
 * Throws for values JSON cannot represent, such as `undefined` or a `bigint`: money goes into
 * hashed JSON as a decimal string.
 */
export function canonicalJson(value: unknown): string {
  const json = canonicalize(value);
  if (json === undefined) {
    throw new Error('Value has no JSON representation');
  }
  return json;
}

/**
 * keccak256 over the UTF-8 bytes of the canonical JSON. This is how `termsHash`, `reasonHash` and
 * `rulingHash` are computed (CLAUDE.md, rule 9).
 */
export function hashCanonicalJson(value: unknown): Hex {
  return keccak256(stringToBytes(canonicalJson(value)));
}
