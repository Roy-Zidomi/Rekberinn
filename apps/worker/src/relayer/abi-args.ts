/**
 * `chain_txs.args` holds decoded arguments as JSON, keyed by ABI parameter name, with integers as
 * decimal strings (CLAUDE.md, rule 3). This turns them back into the values viem encodes, and
 * refuses anything that does not fit the parameter exactly.
 */
import type { JsonValue } from '@rekberin/db';
import type { AbiFunction, AbiParameter } from 'viem';

/** Arguments that do not match the function; the transaction can never be sent. */
export class ArgsError extends Error {
  override name = 'ArgsError';
}

const UINT = /^uint(\d*)$/;
const INT = /^int(\d*)$/;
const FIXED_BYTES = /^bytes(\d+)$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x(?:[0-9a-fA-F]{2})*$/;

/** Width of `uint<N>` or `int<N>`; a bare `uint` is 256 bits. */
function widthOf(digits: string | undefined): number {
  return digits === undefined || digits === '' ? 256 : Number(digits);
}

function integer(
  value: JsonValue | undefined,
  path: string,
  signed: boolean,
  bits: number,
): bigint {
  let parsed: bigint;
  if (typeof value === 'string' && (signed ? /^-?\d+$/ : /^\d+$/).test(value)) {
    parsed = BigInt(value);
  } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
    parsed = BigInt(value);
  } else {
    throw new ArgsError(`${path}: expected an integer as a decimal string`);
  }
  const width = BigInt(bits);
  const min = signed ? -(1n << (width - 1n)) : 0n;
  const max = signed ? (1n << (width - 1n)) - 1n : (1n << width) - 1n;
  if (parsed < min || parsed > max) {
    throw new ArgsError(`${path}: out of range for ${signed ? 'int' : 'uint'}${String(bits)}`);
  }
  return parsed;
}

function hexOfLength(value: JsonValue | undefined, path: string, bytes?: number): string {
  if (typeof value !== 'string' || !HEX.test(value)) {
    throw new ArgsError(`${path}: expected 0x-prefixed hex`);
  }
  if (bytes !== undefined && value.length !== 2 + bytes * 2) {
    throw new ArgsError(`${path}: expected ${String(bytes)} bytes`);
  }
  return value;
}

function fromJson(parameter: AbiParameter, value: JsonValue | undefined, path: string): unknown {
  const { type } = parameter;
  if ('components' in parameter && type === 'tuple') {
    if (
      value === null ||
      value === undefined ||
      typeof value !== 'object' ||
      Array.isArray(value)
    ) {
      throw new ArgsError(`${path}: expected an object`);
    }
    return Object.fromEntries(
      parameter.components.map((component, index) => {
        const name = component.name ?? String(index);
        return [name, fromJson(component, value[name], `${path}.${name}`)];
      }),
    );
  }
  const uint = UINT.exec(type);
  if (uint !== null) return integer(value, path, false, widthOf(uint[1]));
  const int = INT.exec(type);
  if (int !== null) return integer(value, path, true, widthOf(int[1]));
  const fixed = FIXED_BYTES.exec(type);
  if (fixed !== null) return hexOfLength(value, path, Number(fixed[1]));
  switch (type) {
    case 'address':
      if (typeof value === 'string' && ADDRESS.test(value)) return value;
      throw new ArgsError(`${path}: expected an address`);
    case 'bool':
      if (typeof value === 'boolean') return value;
      throw new ArgsError(`${path}: expected a boolean`);
    case 'bytes':
      return hexOfLength(value, path);
    case 'string':
      if (typeof value === 'string') return value;
      throw new ArgsError(`${path}: expected a string`);
    default:
      throw new ArgsError(`${path}: type ${type} is not supported`);
  }
}

/** The arguments of `fn`, in order, from their JSON form. Unknown or missing names are refused. */
export function argsFromJson(fn: AbiFunction, args: JsonValue): unknown[] {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new ArgsError('Arguments must be an object keyed by parameter name');
  }
  const names = fn.inputs.map((input, index) => input.name ?? String(index));
  const unexpected = Object.keys(args).filter((key) => !names.includes(key));
  if (unexpected.length > 0) {
    throw new ArgsError(`Unexpected arguments for ${fn.name}: ${unexpected.join(', ')}`);
  }
  return fn.inputs.map((input, index) => {
    const name = names[index] ?? String(index);
    return fromJson(input, args[name], name);
  });
}
