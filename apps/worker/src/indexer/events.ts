/**
 * Decodes escrow logs into the form `chain_events` stores: the event name, the deal it belongs to,
 * and its arguments as JSON (integers as decimal strings, addresses and hashes in lowercase).
 */
import type { JsonObject, JsonValue } from '@rekberin/db';
import { rekberinEscrowAbi } from '@rekberin/shared';
import {
  AbiEventSignatureNotFoundError,
  DecodeLogDataMismatch,
  DecodeLogTopicsMismatch,
  decodeEventLog,
  type Hex,
} from 'viem';

export interface DecodedEscrowEvent {
  eventName: string;
  /** `dealId` of deal events; null for the others, such as `Withdrawn` or `FeeUpdated`. */
  onchainDealId: Hex | null;
  args: JsonObject;
}

const BYTES32 = /^0x[0-9a-f]{64}$/;

/** Event arguments as JSON: money and other integers never become a JavaScript number. */
export function toJsonValue(value: unknown): JsonValue {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value.startsWith('0x') ? value.toLowerCase() : value;
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toJsonValue(item)]));
  }
  throw new TypeError(`Cannot store a ${typeof value} as event JSON`);
}

/**
 * Decodes one log of the escrow. Returns undefined for a log the ABI does not describe, which the
 * indexer skips: the escrow cannot emit one, so it can only come from a different contract.
 */
export function decodeEscrowLog(log: {
  data: Hex;
  topics: readonly Hex[];
}): DecodedEscrowEvent | undefined {
  const [signature, ...indexed] = log.topics;
  if (signature === undefined) return undefined;
  let decoded;
  try {
    decoded = decodeEventLog({
      abi: rekberinEscrowAbi,
      data: log.data,
      topics: [signature, ...indexed],
      strict: true,
    });
  } catch (error) {
    if (
      error instanceof AbiEventSignatureNotFoundError ||
      error instanceof DecodeLogDataMismatch ||
      error instanceof DecodeLogTopicsMismatch
    ) {
      return undefined;
    }
    throw error;
  }
  const args = toJsonValue(decoded.args);
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError(`Expected named arguments for ${decoded.eventName}`);
  }
  const dealId = args.dealId;
  return {
    eventName: decoded.eventName,
    onchainDealId: typeof dealId === 'string' && BYTES32.test(dealId) ? (dealId as Hex) : null,
    args,
  };
}
