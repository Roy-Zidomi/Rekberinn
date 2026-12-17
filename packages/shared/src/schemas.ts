/**
 * zod schemas for values that cross a boundary (HTTP, job payloads) and are shared by the web app,
 * the API and the worker.
 */
import type { Address, Hex } from 'viem';
import { z } from 'zod';

import { COURIER_CODES, TRACKING_NUMBER_PATTERN } from './couriers.js';
import {
  DEAL_AMOUNT_MAX,
  DEAL_AMOUNT_MIN,
  DEAL_CATEGORIES,
  DEAL_DESCRIPTION_MAX_LENGTH,
  DEAL_PHOTO_MAX_BYTES,
  DEAL_PHOTO_MAX_COUNT,
  DEAL_PHOTO_MIME_TYPES,
  DEAL_TIME_PARAMS,
  DEAL_TITLE_LENGTH,
  type DealTimeParams,
} from './deal.js';

/** An address in any letter case, returned lowercase as the API and the database store it. */
export const addressSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'Expected a 20-byte 0x-prefixed address')
  .transform((value) => value.toLowerCase() as Address);

/** A 32-byte hash, returned lowercase. */
export const bytes32Schema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'Expected a 32-byte 0x-prefixed hash')
  .transform((value) => value.toLowerCase() as Hex);

/**
 * A signature as 0x-prefixed hex: 65 bytes from an EOA, other lengths from smart accounts
 * (ERC-1271), capped at 4 KiB.
 */
export const signatureSchema = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2}){1,4096}$/, 'Expected a 0x-prefixed signature')
  .transform((value) => value.toLowerCase() as Hex);

/**
 * Money in token base units: a decimal string without leading zeros, never a JSON number
 * (docs/02-ARSITEKTUR.md, "Konvensi data").
 */
export const baseUnitsSchema = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,77})$/, 'Expected base units as a decimal string')
  .transform((value) => BigInt(value));

/** Length in Unicode code points, which is what Postgres `char_length` counts. */
export function characterCount(value: string): number {
  // Array.from iterates code points, so an emoji counts once, as in Postgres.
  return Array.from(value).length;
}

/** Trimmed text of `min` to `max` characters. */
function textSchema(min: number, max: number) {
  return z
    .string()
    .trim()
    .refine((value) => characterCount(value) >= min && characterCount(value) <= max, {
      error: `Expected ${String(min)} to ${String(max)} characters`,
    });
}

/**
 * The draft a seller submits. Windows are optional and fall back to the mode's defaults; each one
 * must lie within the escrow's `minWindow` and `maxWindow`.
 */
export function createDealSchema(params: DealTimeParams) {
  const window = z.number().int().min(params.minWindow).max(params.maxWindow);
  return z.strictObject({
    title: textSchema(DEAL_TITLE_LENGTH.min, DEAL_TITLE_LENGTH.max),
    description: textSchema(1, DEAL_DESCRIPTION_MAX_LENGTH),
    category: z.enum(DEAL_CATEGORIES),
    amount: baseUnitsSchema.refine(
      (amount) => amount >= DEAL_AMOUNT_MIN && amount <= DEAL_AMOUNT_MAX,
      { error: 'Amount must be between Rp10.000 and Rp50.000.000' },
    ),
    /** Set for a private offer that only this wallet can pay. */
    buyerAddress: addressSchema.optional(),
    windows: z
      .strictObject({ ship: window, delivery: window, inspection: window })
      .partial()
      .optional(),
  });
}

/**
 * The widest form of {@link createDealSchema}, valid in either mode. The API validates requests
 * with it and then applies the bounds of the running mode.
 */
export const createDealRequestSchema = createDealSchema({
  ...DEAL_TIME_PARAMS.production,
  minWindow: Math.min(DEAL_TIME_PARAMS.demo.minWindow, DEAL_TIME_PARAMS.production.minWindow),
  maxWindow: Math.max(DEAL_TIME_PARAMS.demo.maxWindow, DEAL_TIME_PARAMS.production.maxWindow),
});

export type CreateDealRequest = z.input<typeof createDealRequestSchema>;
export type CreateDealInput = z.output<typeof createDealRequestSchema>;

/** A listing photo the seller is about to upload. The SHA-256 is enforced by the upload URL. */
export const addDealPhotoSchema = z.strictObject({
  mimeType: z.enum(DEAL_PHOTO_MIME_TYPES),
  sha256: bytes32Schema,
  sizeBytes: z.number().int().min(1).max(DEAL_PHOTO_MAX_BYTES),
  /** Defaults to the first free position. */
  position: z
    .number()
    .int()
    .min(0)
    .max(DEAL_PHOTO_MAX_COUNT - 1)
    .optional(),
});

export type AddDealPhotoRequest = z.input<typeof addDealPhotoSchema>;
export type AddDealPhotoInput = z.output<typeof addDealPhotoSchema>;

/** The seller's signature over the deal's `Offer`. */
export const offerSignatureSchema = z.strictObject({ signature: signatureSchema });

export type OfferSignatureRequest = z.input<typeof offerSignatureSchema>;

/** The longest destination city the seller may enter with a resi. */
export const DESTINATION_CITY_MAX_LENGTH = 80;

/**
 * A tracking number (resi) the seller registers before sending `markShipped`. It is kept upper
 * case, as `trackingHash` reads it, so ` jx-123 ` and `JX-123` are the same parcel. The optional
 * destination city is the one on the courier's label: the oracle compares it with the courier's
 * record, and the buyer sees it on the deal. Left empty, it is not checked.
 */
export const registerShipmentSchema = z.strictObject({
  courierCode: z.enum(COURIER_CODES),
  trackingNumber: z
    .string()
    .trim()
    .regex(TRACKING_NUMBER_PATTERN, 'Expected 6 to 40 letters, digits or hyphens')
    .transform((value) => value.toUpperCase()),
  destinationCity: z
    .string()
    .trim()
    .max(DESTINATION_CITY_MAX_LENGTH)
    .regex(/^[\p{L}\p{N} .,'()/-]*$/u, "Expected letters, digits, spaces and . , ' ( ) / -")
    .optional()
    .transform((value) =>
      value === undefined || value === '' ? null : value.replace(/\s+/g, ' '),
    ),
});

export type RegisterShipmentRequest = z.input<typeof registerShipmentSchema>;
export type RegisterShipmentInput = z.output<typeof registerShipmentSchema>;
