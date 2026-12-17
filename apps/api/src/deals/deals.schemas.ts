/**
 * Request and response schemas of the deal endpoints. Requests reuse the shared schemas; the
 * response schemas document the JSON and type what the handlers return.
 */
import type { DealStatus, ShipmentStatus } from '@rekberin/db';
import {
  COURIER_CODES,
  DEAL_CATEGORIES,
  DEAL_PHOTO_MIME_TYPES,
  EIP712_NAME,
  EIP712_VERSION,
} from '@rekberin/shared';
import { z } from 'zod';

import { DEAL_ROLES } from './deal-access.js';

export const DEAL_STATUSES = [
  'draft',
  'awaiting_payment',
  'funded',
  'shipped',
  'delivered',
  'disputed',
  'ruled',
  'panel_review',
  'released',
  'refunded',
  'resolved',
  'expired',
  'cancelled',
] as const satisfies readonly DealStatus[];

export const SHIPMENT_STATUSES = [
  'registered',
  'in_transit',
  'delivered',
  'invalid',
] as const satisfies readonly ShipmentStatus[];

export const dealIdSchema = z.uuid().transform((value) => value.toLowerCase());

/** Codes are upper case; a lower-case link typed by hand still works. */
export const publicCodeSchema = z
  .string()
  .regex(/^[A-Za-z0-9]{8}$/, 'Expected an 8-character code')
  .transform((value) => value.toUpperCase());

export const myDealsQuerySchema = z.object({
  role: z.enum(['seller', 'buyer']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  /** The id of the last deal of the previous page. */
  before: z.uuid().optional(),
});
export type MyDealsQuery = z.output<typeof myDealsQuerySchema>;

const hex = z.string().regex(/^0x[0-9a-f]*$/, 'Lowercase 0x-prefixed hex');
const timestamp = z.iso.datetime();

const photoViewSchema = z.object({
  id: z.uuid(),
  position: z.number().int(),
  mimeType: z.enum(DEAL_PHOTO_MIME_TYPES),
  sha256: hex,
  /** Presigned read URL, valid for 5 minutes. */
  url: z.url(),
});

const offerTypedDataSchema = z.object({
  domain: z.object({
    name: z.literal(EIP712_NAME),
    version: z.literal(EIP712_VERSION),
    chainId: z.number().int(),
    verifyingContract: hex,
  }),
  types: z.object({
    Offer: z.array(z.object({ name: z.string(), type: z.string() }).readonly()).readonly(),
  }),
  primaryType: z.literal('Offer'),
  message: z.object({
    seller: hex,
    buyer: hex,
    token: hex,
    amount: z.string(),
    dealRef: hex,
    termsHash: hex,
    shipWindow: z.number().int(),
    deliveryWindow: z.number().int(),
    inspectionWindow: z.number().int(),
    expiry: z.string(),
  }),
});

const shipmentEventViewSchema = z.object({
  occurredAt: timestamp,
  /** The courier's own words, e.g. "Paket diproses di gudang sortir". */
  description: z.string(),
  location: z.string().nullable(),
});

const shipmentViewSchema = z.object({
  courierCode: z.enum(COURIER_CODES),
  /** The tracking number (resi), decrypted for the deal's parties, panelists and admins only. */
  trackingNumber: z.string(),
  status: z.enum(SHIPMENT_STATUSES),
  /** The city the seller entered with the resi, which the oracle compares with the courier's. */
  destinationCity: z.string().nullable(),
  /** When the oracle last asked the courier. */
  lastCheckedAt: timestamp.nullable(),
  /** When the courier recorded the delivery, as the oracle read it. */
  deliveredAt: timestamp.nullable(),
  /** The courier's history, oldest first: the tracking timeline. */
  events: z.array(shipmentEventViewSchema),
});

const dealViewSchema = z.object({
  id: z.uuid(),
  publicCode: z.string(),
  status: z.enum(DEAL_STATUSES),
  title: z.string(),
  description: z.string(),
  category: z.enum(DEAL_CATEGORIES),
  /** mIDR base units as a decimal string (Rp1 = 100). */
  amount: z.string(),
  token: z.object({ address: hex, decimals: z.number().int() }),
  chainId: z.number().int(),
  escrowAddress: hex,
  onchainDealId: hex,
  dealRef: hex,
  termsHash: hex,
  sellerAddress: hex,
  /** Set when the offer is private to one wallet. */
  offerBuyerAddress: hex.nullable(),
  /** The wallet that funded the deal, from the chain. */
  buyerAddress: hex.nullable(),
  windows: z.object({
    ship: z.number().int(),
    delivery: z.number().int(),
    inspection: z.number().int(),
  }),
  offerExpiresAt: timestamp,
  photos: z.array(photoViewSchema),
  /** Null until the seller registers a tracking number, and for viewers without a role. */
  shipment: shipmentViewSchema.nullable(),
  createdAt: timestamp,
  viewerRoles: z.array(z.enum(DEAL_ROLES)),
});

/** `POST /deals`, `GET /deals/:id` and `POST /deals/:id/offer-signature`. */
export const partyDealViewSchema = dealViewSchema;
export type PartyDealView = z.input<typeof partyDealViewSchema>;

export const offerResponseSchema = z.object({
  typedData: offerTypedDataSchema,
  /** The seller's signature once the offer is signed. */
  signature: hex.nullable(),
});
export type OfferResponse = z.input<typeof offerResponseSchema>;

/** `GET /d/:code`: the link the seller shares. */
export const publicDealViewSchema = dealViewSchema.extend({
  /** What the buyer passes to `fund(offer, sellerSig)`, while the offer can be paid. */
  offer: z.object({ typedData: offerTypedDataSchema, signature: hex }).nullable(),
});
export type PublicDealView = z.input<typeof publicDealViewSchema>;

export const addPhotoResponseSchema = z.object({
  photo: photoViewSchema.omit({ url: true }),
  /** The new terms hash, which now lists the photo. */
  termsHash: hex,
  upload: z.object({
    url: z.url(),
    method: z.literal('PUT'),
    /** Send these headers unchanged; the body must be exactly `sizeBytes` long. */
    headers: z.record(z.string(), z.string()),
    expiresAt: timestamp,
  }),
});
export type AddPhotoResponse = z.input<typeof addPhotoResponseSchema>;

/** `POST /deals/:id/shipment`: what the seller's wallet passes to `markShipped`. */
export const registerShipmentResponseSchema = z.object({
  trackingHash: hex,
  shipment: shipmentViewSchema,
});
export type RegisterShipmentResponse = z.input<typeof registerShipmentResponseSchema>;

export const myDealsResponseSchema = z.object({
  deals: z.array(
    z.object({
      id: z.uuid(),
      publicCode: z.string(),
      role: z.enum(['seller', 'buyer']),
      status: z.enum(DEAL_STATUSES),
      title: z.string(),
      category: z.enum(DEAL_CATEGORIES),
      amount: z.string(),
      offerExpiresAt: timestamp,
      createdAt: timestamp,
    }),
  ),
});
export type MyDealsResponse = z.input<typeof myDealsResponseSchema>;
