/**
 * Jobs an event creates once it is applied (docs/04-SKEMA-DATABASE.md, "Proyeksi event").
 * Idempotency keys follow the deal and the step, not the log, so an event that is applied again,
 * or mined again after a reorg, never notifies twice.
 */
import type { JsonObject } from '@rekberin/db';
import {
  disputeOpenedIdempotencyKey,
  notifySendIdempotencyKey,
  oracleTrackIdempotencyKey,
  type JobQueue,
  type NotificationTemplate,
  type NotifySendPayload,
} from '@rekberin/shared';

import { eventArgs, parseArgs, type ChainEvent } from './projection.js';

export interface FollowUpJob {
  queue: JobQueue;
  payload: JsonObject;
  idempotencyKey: string;
}

export interface DealParties {
  dealId: string;
  sellerId: string;
  /** Null while the buyer's wallet has no account. */
  buyerId: string | null;
}

function notify(
  template: NotificationTemplate,
  dealId: string,
  recipients: readonly (string | null)[],
  params: Record<string, string> = {},
): FollowUpJob[] {
  return recipients
    .filter((userId): userId is string => userId !== null)
    .map((userId) => {
      const payload: NotifySendPayload = { userId, template, dealId, params };
      return {
        queue: 'notify.send',
        payload,
        idempotencyKey: notifySendIdempotencyKey(template, dealId, userId),
      };
    });
}

/** Follow-ups of an event of a deal: notifications, plus the oracle and dispute jobs. */
export function dealEventFollowUps(event: ChainEvent, parties: DealParties): FollowUpJob[] {
  const { dealId, sellerId, buyerId } = parties;
  switch (event.eventName) {
    case 'DealFunded':
      return notify('deal.funded', dealId, [sellerId, buyerId]);
    case 'DealShipped':
      return [
        {
          queue: 'oracle.track',
          payload: { dealId },
          idempotencyKey: oracleTrackIdempotencyKey(dealId),
        },
        ...notify('deal.shipped', dealId, [buyerId]),
      ];
    case 'DeliveryAttested':
      // Status Invalid is followed by DisputeOpened, which notifies both parties.
      return parseArgs(event, eventArgs.DeliveryAttested).status === 1
        ? notify('deal.delivered', dealId, [buyerId, sellerId])
        : [];
    case 'DisputeOpened':
      return [
        {
          queue: 'dispute.opened',
          payload: { dealId },
          idempotencyKey: disputeOpenedIdempotencyKey(dealId),
        },
        ...notify('deal.disputed', dealId, [buyerId, sellerId]),
      ];
    case 'RulingSubmitted': {
      const { buyerBps } = parseArgs(event, eventArgs.RulingSubmitted);
      return notify('deal.ruled', dealId, [buyerId, sellerId], { buyerBps: String(buyerBps) });
    }
    case 'PanelReviewStarted':
      return notify('deal.panel_review', dealId, [buyerId, sellerId]);
    case 'DealReleased': {
      const { sellerAmount, fee } = parseArgs(event, eventArgs.DealReleased);
      return notify('deal.released', dealId, [sellerId, buyerId], { sellerAmount, fee });
    }
    case 'DealRefunded': {
      const { buyerAmount } = parseArgs(event, eventArgs.DealRefunded);
      return notify('deal.refunded', dealId, [buyerId, sellerId], { buyerAmount });
    }
    case 'DealResolved': {
      const args = parseArgs(event, eventArgs.DealResolved);
      return notify('deal.resolved', dealId, [buyerId, sellerId], {
        buyerBps: String(args.buyerBps),
        buyerAmount: args.buyerAmount,
        sellerAmount: args.sellerAmount,
        fee: args.fee,
      });
    }
    default:
      return [];
  }
}

/** Follow-up of a `Withdrawn` event: a notification for the account, if it has a user. */
export function withdrawalFollowUps(event: ChainEvent, userId: string | null): FollowUpJob[] {
  if (userId === null) return [];
  const { amount, token } = parseArgs(event, eventArgs.Withdrawn);
  const payload: NotifySendPayload = {
    userId,
    template: 'funds.withdrawn',
    dealId: null,
    params: { amount, token },
  };
  return [
    {
      queue: 'notify.send',
      payload,
      idempotencyKey: notifySendIdempotencyKey(
        'funds.withdrawn',
        `${event.txHash}:${String(event.logIndex)}`,
        userId,
      ),
    },
  ];
}
