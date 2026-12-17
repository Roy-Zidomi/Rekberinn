/**
 * The `Offer` typed data as JSON, for the API. JSON has no bigint, so `amount` and `expiry` travel
 * as decimal strings; the windows fit in a JSON number.
 */
import type { Address, Hex } from 'viem';
import { z } from 'zod';

import {
  EIP712_NAME,
  EIP712_VERSION,
  rekberinDomain,
  rekberinTypedData,
  rekberinTypes,
  type OfferMessage,
  type RekberinDomain,
} from './eip712.js';
import { addressSchema, bytes32Schema } from './schemas.js';

const uintString = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,77})$/, 'Expected an unsigned integer as a decimal string')
  .transform((value) => BigInt(value));

const uint32 = z.number().int().min(0).max(0xffff_ffff);

export interface OfferMessageJson {
  seller: Address;
  buyer: Address;
  token: Address;
  amount: string;
  dealRef: Hex;
  termsHash: Hex;
  shipWindow: number;
  deliveryWindow: number;
  inspectionWindow: number;
  expiry: string;
}

/** Parses an {@link OfferMessageJson} back into the message viem signs and hashes. */
export const offerMessageJsonSchema = z.strictObject({
  seller: addressSchema,
  buyer: addressSchema,
  token: addressSchema,
  amount: uintString,
  dealRef: bytes32Schema,
  termsHash: bytes32Schema,
  shipWindow: uint32,
  deliveryWindow: uint32,
  inspectionWindow: uint32,
  expiry: uintString,
}) satisfies z.ZodType<OfferMessage>;

export function offerMessageToJson(message: OfferMessage): OfferMessageJson {
  return {
    seller: message.seller.toLowerCase() as Address,
    buyer: message.buyer.toLowerCase() as Address,
    token: message.token.toLowerCase() as Address,
    amount: message.amount.toString(),
    dealRef: message.dealRef.toLowerCase() as Hex,
    termsHash: message.termsHash.toLowerCase() as Hex,
    shipWindow: message.shipWindow,
    deliveryWindow: message.deliveryWindow,
    inspectionWindow: message.inspectionWindow,
    expiry: message.expiry.toString(),
  };
}

export interface OfferTypedDataJson {
  domain: RekberinDomain;
  types: { Offer: typeof rekberinTypes.Offer };
  primaryType: 'Offer';
  message: OfferMessageJson;
}

/** What `GET /deals/:id/offer` returns: everything a wallet needs to sign the offer. */
export function offerTypedDataToJson(
  domain: RekberinDomain,
  message: OfferMessage,
): OfferTypedDataJson {
  return {
    domain,
    types: { Offer: rekberinTypes.Offer },
    primaryType: 'Offer',
    message: offerMessageToJson(message),
  };
}

/**
 * Reads {@link OfferTypedDataJson} into typed data for viem. Only the domain and the message are
 * taken from the input; the types always come from `rekberinTypes`, so a client never signs a
 * struct definition it received over the network.
 */
export const offerTypedDataJsonSchema = z
  .object({
    domain: z.object({
      name: z.literal(EIP712_NAME),
      version: z.literal(EIP712_VERSION),
      chainId: z.number().int().positive(),
      verifyingContract: addressSchema,
    }),
    primaryType: z.literal('Offer'),
    message: offerMessageJsonSchema,
  })
  .transform(({ domain, message }) =>
    rekberinTypedData(rekberinDomain(domain.chainId, domain.verifyingContract), 'Offer', message),
  );
