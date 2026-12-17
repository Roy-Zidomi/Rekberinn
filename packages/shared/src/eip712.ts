/**
 * EIP-712 messages of the Rekberin escrow. This is the only definition of these types in
 * TypeScript (CLAUDE.md, rule 4): a mirror of contracts/src/libraries/RekberinTypes.sol, checked
 * against the fixture the Solidity and Python tests share, contracts/test/fixtures/eip712.json.
 */
import {
  encodeAbiParameters,
  keccak256,
  type Address,
  type Hex,
  type TypedDataDefinition,
} from 'viem';

export const EIP712_NAME = 'Rekberin';
export const EIP712_VERSION = '1';

/**
 * The four message types. Field order is part of each type hash, so it must stay exactly as in
 * RekberinTypes.sol and docs/03-DESAIN-KONTRAK.md ("Pesan EIP-712").
 */
export const rekberinTypes = {
  Offer: [
    { name: 'seller', type: 'address' },
    { name: 'buyer', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'dealRef', type: 'bytes32' },
    { name: 'termsHash', type: 'bytes32' },
    { name: 'shipWindow', type: 'uint32' },
    { name: 'deliveryWindow', type: 'uint32' },
    { name: 'inspectionWindow', type: 'uint32' },
    { name: 'expiry', type: 'uint64' },
  ],
  DeliveryAttestation: [
    { name: 'dealId', type: 'bytes32' },
    { name: 'trackingHash', type: 'bytes32' },
    { name: 'status', type: 'uint8' },
    { name: 'observedAt', type: 'uint64' },
    { name: 'deadline', type: 'uint64' },
  ],
  Ruling: [
    { name: 'dealId', type: 'bytes32' },
    { name: 'buyerBps', type: 'uint16' },
    { name: 'escalate', type: 'bool' },
    { name: 'rulingHash', type: 'bytes32' },
    { name: 'deadline', type: 'uint64' },
  ],
  Settlement: [
    { name: 'dealId', type: 'bytes32' },
    { name: 'buyerBps', type: 'uint16' },
    { name: 'deadline', type: 'uint64' },
  ],
} as const;

export type RekberinPrimaryType = keyof typeof rekberinTypes;

/**
 * A message as viem types it: integers up to 48 bits are `number`, wider ones (`uint64`,
 * `uint256`) are `bigint`, so amounts never become floats.
 */
export type RekberinMessage<P extends RekberinPrimaryType> = TypedDataDefinition<
  typeof rekberinTypes,
  P
>['message'];

export type OfferMessage = RekberinMessage<'Offer'>;
export type DeliveryAttestationMessage = RekberinMessage<'DeliveryAttestation'>;
export type RulingMessage = RekberinMessage<'Ruling'>;
export type SettlementMessage = RekberinMessage<'Settlement'>;

/** Statuses the oracle attests. Mirrors RekberinTypes.DELIVERY_DELIVERED and DELIVERY_INVALID. */
export const DELIVERY_STATUS = {
  delivered: 1,
  invalid: 2,
} as const;

export interface RekberinDomain {
  name: typeof EIP712_NAME;
  version: typeof EIP712_VERSION;
  chainId: number;
  verifyingContract: Address;
}

/** The EIP-712 domain of the escrow deployed at `verifyingContract` on `chainId`. */
export function rekberinDomain(chainId: number, verifyingContract: Address): RekberinDomain {
  return { name: EIP712_NAME, version: EIP712_VERSION, chainId, verifyingContract };
}

/** Typed data for viem's hashTypedData, signTypedData and verifyTypedData. */
export function rekberinTypedData<P extends RekberinPrimaryType>(
  domain: RekberinDomain,
  primaryType: P,
  message: RekberinMessage<P>,
) {
  return { domain, types: rekberinTypes, primaryType, message };
}

/**
 * The id of the deal an offer funds: keccak256(abi.encode(seller, dealRef)), as
 * RekberinTypes.dealId computes it. One offer can fund only one deal.
 */
export function computeDealId(seller: Address, dealRef: Hex): Hex {
  return keccak256(
    encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [seller, dealRef]),
  );
}
