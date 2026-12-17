import { sql, type Db } from '@rekberin/db';
import { offerExpirePayloadSchema, type OfferExpirePayload } from '@rekberin/shared';

import { defineQueue, type RegisteredQueue } from '../runner/runner.js';

export type OfferExpireOutcome = 'expired' | 'unchanged';

/** The offer can still be paid: the job ran early and must run again later. */
export class OfferNotDueError extends Error {
  constructor(
    readonly dealId: string,
    readonly expiresAt: Date,
  ) {
    super(`The offer of deal ${dealId} can be paid until ${expiresAt.toISOString()}`);
    this.name = 'OfferNotDueError';
  }
}

/**
 * Handles `offer.expire`: an offer nobody paid becomes `expired` once `offer_expires_at` has
 * passed, the moment `fund()` starts reverting with `OfferExpired` (`block.timestamp > expiry`).
 * A deal that moved on (funded, cancelled, already expired) is left alone, so a repeated job is
 * harmless. If a payment mined at the deadline is indexed after this ran, the indexer's
 * `DealFunded` projection still wins: the chain is the source of truth.
 */
export async function expireOffer(
  db: Db,
  payload: OfferExpirePayload,
): Promise<OfferExpireOutcome> {
  const expired = await db
    .updateTable('deals')
    .set({ status: 'expired' })
    .where('id', '=', payload.dealId)
    .where('status', '=', 'awaiting_payment')
    .where('offer_expires_at', '<', sql<Date>`now()`)
    .returning('id')
    .executeTakeFirst();
  if (expired !== undefined) return 'expired';

  const deal = await db
    .selectFrom('deals')
    .select(['status', 'offer_expires_at'])
    .where('id', '=', payload.dealId)
    .executeTakeFirst();
  if (deal?.status === 'awaiting_payment') {
    throw new OfferNotDueError(payload.dealId, deal.offer_expires_at);
  }
  return 'unchanged';
}

/** The `offer.expire` queue. An early run fails with {@link OfferNotDueError} and is retried. */
export function offerExpireQueue(db: Db): RegisteredQueue {
  return defineQueue({
    queue: 'offer.expire',
    schema: offerExpirePayloadSchema,
    concurrency: 2,
    handle: async (payload, context) => {
      const outcome = await expireOffer(db, payload);
      context.logger.info({ dealId: payload.dealId, outcome }, 'offer expiry checked');
    },
  });
}
