/**
 * Contracts of the jobs in the `jobs` table: queue names in `domain.action` form and the zod
 * schema of each payload (CLAUDE.md, "Konvensi"). Producers and the worker share them.
 */
import { z } from 'zod';

/** Moves an unpaid offer to `expired` once `offer_expires_at` has passed. */
export const offerExpirePayloadSchema = z.strictObject({ dealId: z.uuid() });

export type OfferExpirePayload = z.infer<typeof offerExpirePayloadSchema>;

/** Runs every minute: deadlines that passed become chain_txs, stuck jobs return to the queue. */
export const keeperScanPayloadSchema = z.strictObject({});

/** Polls the courier for a shipped deal (phase 5). Created by the indexer on `DealShipped`. */
export const oracleTrackPayloadSchema = z.strictObject({ dealId: z.uuid() });

export type OracleTrackPayload = z.infer<typeof oracleTrackPayloadSchema>;

/** Starts the evidence window of a dispute (phase 6). Created by the indexer on `DisputeOpened`. */
export const disputeOpenedPayloadSchema = z.strictObject({ dealId: z.uuid() });

export type DisputeOpenedPayload = z.infer<typeof disputeOpenedPayloadSchema>;

/** Every message the notifier knows; the worker renders each one in Bahasa Indonesia. */
export const NOTIFICATION_TEMPLATES = [
  'deal.funded',
  'deal.shipped',
  'deal.delivered',
  'deal.disputed',
  'deal.ruled',
  'deal.panel_review',
  'deal.released',
  'deal.refunded',
  'deal.resolved',
  'deal.ship_window_passed',
  'funds.withdrawn',
] as const;

export type NotificationTemplate = (typeof NOTIFICATION_TEMPLATES)[number];

/**
 * One notification to one user, in the app and by email when the user has a verified address.
 * `params` carries event values the deal row does not have, such as the amounts of a split, as
 * decimal strings.
 */
export const notifySendPayloadSchema = z.strictObject({
  userId: z.uuid(),
  template: z.enum(NOTIFICATION_TEMPLATES),
  dealId: z.uuid().nullable(),
  params: z.record(z.string(), z.string()),
});

export type NotifySendPayload = z.infer<typeof notifySendPayloadSchema>;

export const jobPayloadSchemas = {
  'offer.expire': offerExpirePayloadSchema,
  'keeper.scan': keeperScanPayloadSchema,
  'oracle.track': oracleTrackPayloadSchema,
  'dispute.opened': disputeOpenedPayloadSchema,
  'notify.send': notifySendPayloadSchema,
} as const;

export type JobQueue = keyof typeof jobPayloadSchemas;

export type JobPayload<Q extends JobQueue> = z.infer<(typeof jobPayloadSchemas)[Q]>;

/** One expiry job per deal, however often the offer is signed. */
export function offerExpireIdempotencyKey(dealId: string): string {
  return `offer.expire:${dealId}`;
}

/** Tracking starts once per deal; the oracle schedules its own follow-up checks. */
export function oracleTrackIdempotencyKey(dealId: string): string {
  return `oracle.track:${dealId}`;
}

/** A deal has at most one dispute (`disputes.deal_id` is unique). */
export function disputeOpenedIdempotencyKey(dealId: string): string {
  return `dispute.opened:${dealId}`;
}

/**
 * One notification per template, subject and recipient. The subject is the deal id for deal
 * messages, which each happen once per deal, and the transaction hash for withdrawals.
 */
export function notifySendIdempotencyKey(
  template: NotificationTemplate,
  subject: string,
  userId: string,
): string {
  return `notify.send:${template}:${subject}:${userId}`;
}
