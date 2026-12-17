/**
 * Contracts of the jobs in the `jobs` table: queue names in `domain.action` form and the zod
 * schema of each payload (CLAUDE.md, "Konvensi"). Producers and the worker share them.
 */
import { z } from 'zod';

/** Moves an unpaid offer to `expired` once `offer_expires_at` has passed. */
export const offerExpirePayloadSchema = z.strictObject({ dealId: z.uuid() });

export type OfferExpirePayload = z.infer<typeof offerExpirePayloadSchema>;

export const jobPayloadSchemas = {
  'offer.expire': offerExpirePayloadSchema,
} as const;

export type JobQueue = keyof typeof jobPayloadSchemas;

export type JobPayload<Q extends JobQueue> = z.infer<(typeof jobPayloadSchemas)[Q]>;

/** One expiry job per deal, however often the offer is signed. */
export function offerExpireIdempotencyKey(dealId: string): string {
  return `offer.expire:${dealId}`;
}
