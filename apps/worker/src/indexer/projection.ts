/**
 * The projection of one deal (docs/04-SKEMA-DATABASE.md, "Proyeksi event"): a pure function from
 * the deal's events, in chain order, to the state the database should show. The same events
 * always give the same result, so projecting again after a reorg, or after an event arrived
 * twice, is safe. Each event is checked against the state machine of the escrow
 * (docs/03-DESAIN-KONTRAK.md); an impossible order means a bug or bad data, and is refused.
 */
import type { JsonObject } from '@rekberin/db';
import { addressSchema, BPS, bytes32Schema } from '@rekberin/shared';
import type { Address, Hex } from 'viem';
import { z } from 'zod';

export type OnchainDealStatus =
  | 'funded'
  | 'shipped'
  | 'delivered'
  | 'disputed'
  | 'ruled'
  | 'panel_review'
  | 'released'
  | 'refunded'
  | 'resolved';

const ACTIVE: readonly OnchainDealStatus[] = [
  'funded',
  'shipped',
  'delivered',
  'disputed',
  'ruled',
  'panel_review',
];

/** A stored `chain_events` row, as the projection reads it. */
export interface ChainEvent {
  /** `chain_events.id` as a decimal string. */
  id: string;
  eventName: string;
  args: JsonObject;
  txHash: Hex;
  logIndex: number;
  blockTimestamp: Date;
}

export type ShipmentStatus = 'in_transit' | 'delivered' | 'invalid';
export type DisputeStatus = 'evidence' | 'ruled' | 'panel_review' | 'resolved' | 'withdrawn';
export type ReviewReason = 'appeal' | 'wasit_referral' | 'ruling_timeout';
export type ResolutionVia = 'wasit' | 'panel' | 'settlement' | 'fallback';

export interface DisputeFacts {
  status: DisputeStatus;
  openedAt: Date;
  openedBy: Address;
  reasonHash: Hex;
  /** Opened by an oracle attestation of status Invalid, in the same transaction. */
  byOracle: boolean;
  resolvedAt: Date | null;
}

export interface PanelReviewFacts {
  startedAt: Date;
  reason: ReviewReason;
  /** The party that appealed or escalated, or the Wasit signer for a referral. */
  by: Address;
}

export interface ResolutionFacts {
  via: ResolutionVia;
  buyerBps: number;
  buyerAmount: string;
  sellerAmount: string;
  fee: string;
  rulingHash: Hex;
}

export interface DealProjection {
  status: OnchainDealStatus;
  buyerAddress: Address;
  feeBps: number;
  /** Share of the buyer once the deal is final: 0 released, 10,000 refunded, the split if resolved. */
  finalBuyerBps: number | null;
  fundedAt: Date;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  disputedAt: Date | null;
  ruledAt: Date | null;
  panelAt: Date | null;
  closedAt: Date | null;
  /** Id of the last event applied, for `deals.last_event_id`. */
  lastEventId: string;
  trackingHash: Hex | null;
  shipmentStatus: ShipmentStatus | null;
  dispute: DisputeFacts | null;
  panelReview: PanelReviewFacts | null;
  /** The Wasit ruling that moved the deal to Ruled. */
  ruling: { buyerBps: number; rulingHash: Hex } | null;
  resolution: ResolutionFacts | null;
}

/** An event that cannot follow the events before it, or with arguments that do not parse. */
export class ProjectionError extends Error {
  override name = 'ProjectionError';

  constructor(event: ChainEvent, problem: string) {
    super(`${event.eventName} (chain event ${event.id}): ${problem}`);
  }
}

const integerString = z.string().regex(/^\d+$/);
const smallInteger = z.number().int().nonnegative();

/** Arguments as `toJsonValue` stores them: uint8 and uint16 as numbers, wider integers as strings. */
export const eventArgs = {
  DealFunded: z.object({ buyer: addressSchema, feeBps: smallInteger }),
  DealShipped: z.object({ trackingHash: bytes32Schema }),
  DeliveryAttested: z.object({ status: smallInteger, observedAt: integerString }),
  DisputeOpened: z.object({ openedBy: addressSchema, reasonHash: bytes32Schema }),
  RulingSubmitted: z.object({ buyerBps: smallInteger, rulingHash: bytes32Schema }),
  PanelReviewStarted: z.object({ by: addressSchema, reason: smallInteger }),
  DealReleased: z.object({ sellerAmount: integerString, fee: integerString }),
  DealRefunded: z.object({ buyerAmount: integerString }),
  DealResolved: z.object({
    via: smallInteger,
    buyerBps: smallInteger,
    buyerAmount: integerString,
    sellerAmount: integerString,
    fee: integerString,
    rulingHash: bytes32Schema,
  }),
  Withdrawn: z.object({ token: addressSchema, account: addressSchema, amount: integerString }),
} as const;

export function parseArgs<S extends z.ZodType>(event: ChainEvent, schema: S): z.output<S> {
  const parsed = schema.safeParse(event.args);
  if (!parsed.success) {
    throw new ProjectionError(event, `invalid arguments: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/** `IRekberinEscrow.ReviewReason`; 0 (None) never appears in an event. */
const REVIEW_REASONS: Readonly<Record<number, ReviewReason>> = {
  1: 'appeal',
  2: 'wasit_referral',
  3: 'ruling_timeout',
};

/** `IRekberinEscrow.Resolution`; 0 (None) never appears in an event. */
const RESOLUTIONS: Readonly<Record<number, ResolutionVia>> = {
  1: 'wasit',
  2: 'panel',
  3: 'settlement',
  4: 'fallback',
};

/** `DeliveryAttestation.status` (RekberinTypes.DELIVERY_DELIVERED and DELIVERY_INVALID). */
const DELIVERED = 1;
const INVALID = 2;

function expectStatus(
  deal: DealProjection,
  event: ChainEvent,
  allowed: readonly OnchainDealStatus[],
): void {
  if (!allowed.includes(deal.status)) {
    throw new ProjectionError(event, `not possible while the deal is ${deal.status}`);
  }
}

function openDispute(deal: DealProjection, event: ChainEvent): DisputeFacts {
  if (deal.dispute === null) throw new ProjectionError(event, 'the deal has no dispute');
  return deal.dispute;
}

/** Moves the deal to a final status; an open dispute ends with it. */
function close(
  deal: DealProjection,
  event: ChainEvent,
  status: 'released' | 'refunded' | 'resolved',
  buyerBps: number,
): void {
  expectStatus(deal, event, ACTIVE);
  deal.status = status;
  deal.closedAt = event.blockTimestamp;
  deal.finalBuyerBps = buyerBps;
  if (deal.dispute !== null) {
    // A split ends the dispute as decided; a release or refund means a party gave in.
    deal.dispute.status = status === 'resolved' ? 'resolved' : 'withdrawn';
    deal.dispute.resolvedAt = event.blockTimestamp;
  }
}

/**
 * Projects the events of one deal, ordered by block number and log index. Returns null when there
 * are none, for instance after a reorg removed the funding: the deal is then off-chain again.
 */
export function projectDeal(events: readonly ChainEvent[]): DealProjection | null {
  let deal: DealProjection | null = null;
  let invalidShipmentTx: Hex | null = null;

  for (const event of events) {
    const at = event.blockTimestamp;
    if (event.eventName === 'DealFunded') {
      if (deal !== null) throw new ProjectionError(event, 'the deal is already funded');
      const args = parseArgs(event, eventArgs.DealFunded);
      deal = {
        status: 'funded',
        buyerAddress: args.buyer,
        feeBps: args.feeBps,
        finalBuyerBps: null,
        fundedAt: at,
        shippedAt: null,
        deliveredAt: null,
        disputedAt: null,
        ruledAt: null,
        panelAt: null,
        closedAt: null,
        lastEventId: event.id,
        trackingHash: null,
        shipmentStatus: null,
        dispute: null,
        panelReview: null,
        ruling: null,
        resolution: null,
      };
      continue;
    }
    if (deal === null) throw new ProjectionError(event, 'the deal was never funded');

    switch (event.eventName) {
      case 'DealShipped': {
        expectStatus(deal, event, ['funded']);
        deal.status = 'shipped';
        deal.shippedAt = at;
        deal.trackingHash = parseArgs(event, eventArgs.DealShipped).trackingHash;
        deal.shipmentStatus = 'in_transit';
        break;
      }
      case 'DeliveryAttested': {
        expectStatus(deal, event, ['shipped']);
        const { status } = parseArgs(event, eventArgs.DeliveryAttested);
        if (status === DELIVERED) {
          deal.status = 'delivered';
          deal.deliveredAt = at;
          deal.shipmentStatus = 'delivered';
        } else if (status === INVALID) {
          // The escrow opens the dispute right after, in the same transaction.
          deal.shipmentStatus = 'invalid';
          invalidShipmentTx = event.txHash;
        } else {
          throw new ProjectionError(event, `unknown delivery status ${String(status)}`);
        }
        break;
      }
      case 'DisputeOpened': {
        expectStatus(deal, event, ['shipped', 'delivered']);
        const args = parseArgs(event, eventArgs.DisputeOpened);
        deal.status = 'disputed';
        deal.disputedAt = at;
        deal.dispute = {
          status: 'evidence',
          openedAt: at,
          openedBy: args.openedBy,
          reasonHash: args.reasonHash,
          byOracle: invalidShipmentTx === event.txHash,
          resolvedAt: null,
        };
        break;
      }
      case 'RulingSubmitted': {
        expectStatus(deal, event, ['disputed']);
        const args = parseArgs(event, eventArgs.RulingSubmitted);
        deal.status = 'ruled';
        deal.ruledAt = at;
        deal.ruling = { buyerBps: args.buyerBps, rulingHash: args.rulingHash };
        openDispute(deal, event).status = 'ruled';
        break;
      }
      case 'PanelReviewStarted': {
        expectStatus(deal, event, ['disputed', 'ruled']);
        const args = parseArgs(event, eventArgs.PanelReviewStarted);
        const reason = REVIEW_REASONS[args.reason];
        if (reason === undefined) {
          throw new ProjectionError(event, `unknown review reason ${String(args.reason)}`);
        }
        deal.status = 'panel_review';
        deal.panelAt = at;
        deal.panelReview = { startedAt: at, reason, by: args.by };
        openDispute(deal, event).status = 'panel_review';
        break;
      }
      case 'DealReleased': {
        parseArgs(event, eventArgs.DealReleased);
        close(deal, event, 'released', 0);
        break;
      }
      case 'DealRefunded': {
        parseArgs(event, eventArgs.DealRefunded);
        close(deal, event, 'refunded', BPS);
        break;
      }
      case 'DealResolved': {
        const args = parseArgs(event, eventArgs.DealResolved);
        const via = RESOLUTIONS[args.via];
        if (via === undefined) {
          throw new ProjectionError(event, `unknown resolution ${String(args.via)}`);
        }
        close(deal, event, 'resolved', args.buyerBps);
        deal.resolution = {
          via,
          buyerBps: args.buyerBps,
          buyerAmount: args.buyerAmount,
          sellerAmount: args.sellerAmount,
          fee: args.fee,
          rulingHash: args.rulingHash,
        };
        break;
      }
      default:
        throw new ProjectionError(event, 'not an event of a deal');
    }
    deal.lastEventId = event.id;
  }
  return deal;
}
