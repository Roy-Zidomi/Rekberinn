/**
 * The parts of the API's responses the web app reads (apps/api/src/**\/*.schemas.ts). Responses
 * are checked at the boundary like any other input.
 */
import { COURIER_CODES, DEAL_CATEGORIES, DEAL_PHOTO_MIME_TYPES } from '@rekberin/shared';
import type { Address, Hex } from 'viem';
import { z } from 'zod';

const hex = z
  .string()
  .regex(/^0x[0-9a-f]*$/, 'Lowercase 0x-prefixed hex')
  .transform((value) => value as Hex);
const address = z
  .string()
  .regex(/^0x[0-9a-f]{40}$/, 'Lowercase address')
  .transform((value) => value as Address);
const timestamp = z.iso.datetime();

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
] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export const sessionSchema = z.object({
  user: z.object({
    id: z.uuid(),
    walletAddress: address,
    displayName: z.string().nullable(),
    roles: z.array(z.string()),
  }),
  csrfToken: z.string().min(1),
});
export type Session = z.output<typeof sessionSchema>;

export const nonceSchema = z.object({ nonce: z.string().min(8), expiresAt: timestamp });

/** Kept as JSON: `offerTypedDataJsonSchema` from @rekberin/shared turns it into typed data. */
const offerTypedDataSchema = z.object({
  domain: z.object({
    name: z.string(),
    version: z.string(),
    chainId: z.number().int(),
    verifyingContract: address,
  }),
  primaryType: z.literal('Offer'),
  message: z.record(z.string(), z.union([z.string(), z.number()])),
});

const photoSchema = z.object({
  id: z.uuid(),
  position: z.number().int(),
  mimeType: z.enum(DEAL_PHOTO_MIME_TYPES),
  url: z.url(),
});

const shipmentEventSchema = z.object({
  occurredAt: timestamp,
  /** The courier's own words. */
  description: z.string(),
  location: z.string().nullable(),
});
export type ShipmentEvent = z.output<typeof shipmentEventSchema>;

const shipmentSchema = z.object({
  courierCode: z.enum(COURIER_CODES),
  trackingNumber: z.string(),
  status: z.enum(['registered', 'in_transit', 'delivered', 'invalid']),
  /** The city the seller entered with the resi. */
  destinationCity: z.string().nullable(),
  /** When the oracle last asked the courier. */
  lastCheckedAt: timestamp.nullable(),
  deliveredAt: timestamp.nullable(),
  /** The courier's history, oldest first. */
  events: z.array(shipmentEventSchema),
});
export type ShipmentView = z.output<typeof shipmentSchema>;

export const dealViewSchema = z.object({
  id: z.uuid(),
  publicCode: z.string(),
  status: z.enum(DEAL_STATUSES),
  title: z.string(),
  description: z.string(),
  category: z.enum(DEAL_CATEGORIES),
  /** mIDR base units as a decimal string. */
  amount: z.string().regex(/^\d+$/),
  token: z.object({ address, decimals: z.number().int() }),
  chainId: z.number().int(),
  escrowAddress: address,
  onchainDealId: hex,
  termsHash: hex,
  sellerAddress: address,
  offerBuyerAddress: address.nullable(),
  buyerAddress: address.nullable(),
  windows: z.object({
    ship: z.number().int(),
    delivery: z.number().int(),
    inspection: z.number().int(),
  }),
  offerExpiresAt: timestamp,
  photos: z.array(photoSchema),
  shipment: shipmentSchema.nullable(),
  createdAt: timestamp,
  viewerRoles: z.array(z.enum(['seller', 'buyer', 'panelist', 'admin'])),
});
export type DealView = z.output<typeof dealViewSchema>;

export const publicDealViewSchema = dealViewSchema.extend({
  offer: z.object({ typedData: offerTypedDataSchema, signature: hex }).nullable(),
});
export type PublicDealView = z.output<typeof publicDealViewSchema>;

export const offerResponseSchema = z.object({
  typedData: offerTypedDataSchema,
  signature: hex.nullable(),
});

export const addPhotoResponseSchema = z.object({
  photo: z.object({ id: z.uuid(), position: z.number().int() }),
  upload: z.object({
    url: z.url(),
    method: z.literal('PUT'),
    headers: z.record(z.string(), z.string()),
  }),
});

export const registerShipmentResponseSchema = z.object({
  trackingHash: hex,
  shipment: shipmentSchema,
});

export const myDealsResponseSchema = z.object({
  deals: z.array(
    z.object({
      id: z.uuid(),
      publicCode: z.string(),
      role: z.enum(['seller', 'buyer']),
      status: z.enum(DEAL_STATUSES),
      title: z.string(),
      category: z.enum(DEAL_CATEGORIES),
      amount: z.string().regex(/^\d+$/),
      offerExpiresAt: timestamp,
      createdAt: timestamp,
    }),
  ),
});
export type MyDeal = z.output<typeof myDealsResponseSchema>['deals'][number];

export const notificationsResponseSchema = z.object({
  notifications: z.array(
    z.object({
      id: z.uuid(),
      template: z.string(),
      title: z.string(),
      body: z.string(),
      dealId: z.uuid().nullable(),
      /** A deal page of this app, e.g. `/d/K7Q2M9XA`; nothing else is followed. */
      path: z
        .string()
        .regex(/^\/d\/[A-Za-z0-9]+$/)
        .nullable(),
      createdAt: timestamp,
      readAt: timestamp.nullable(),
    }),
  ),
  unreadCount: z.number().int().min(0),
});
export type AppNotification = z.output<typeof notificationsResponseSchema>['notifications'][number];

export const markNotificationsReadResponseSchema = z.object({
  unreadCount: z.number().int().min(0),
});

export const errorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});
