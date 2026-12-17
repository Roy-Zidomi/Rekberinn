/**
 * How a deal's status and deadlines read from the escrow (IRekberinEscrow). Once a deal is on
 * chain these come from the contract, not from the API's projection, which trails the chain by
 * the indexer's confirmations.
 */
import type { DealStatus } from './api-schemas';

/** IRekberinEscrow.State, by index. */
export const ESCROW_STATES = [
  'None',
  'Funded',
  'Shipped',
  'Delivered',
  'Disputed',
  'Ruled',
  'PanelReview',
  'Released',
  'Refunded',
  'Resolved',
] as const;
export type EscrowState = (typeof ESCROW_STATES)[number];

export function escrowState(index: number): EscrowState {
  return ESCROW_STATES[index] ?? 'None';
}

const STATUS_OF_STATE: Record<EscrowState, DealStatus | null> = {
  None: null,
  Funded: 'funded',
  Shipped: 'shipped',
  Delivered: 'delivered',
  Disputed: 'disputed',
  Ruled: 'ruled',
  PanelReview: 'panel_review',
  Released: 'released',
  Refunded: 'refunded',
  Resolved: 'resolved',
};

/**
 * The status to show: the escrow's once the deal is on chain, otherwise the API's. An unpaid offer
 * counts as expired once the chain's clock passes its expiry, as `fund` would revert.
 */
export function liveStatus(
  apiStatus: DealStatus,
  chainState: number | undefined,
  offerExpiry: number,
  chainNow: number | null,
): DealStatus {
  const fromChain = chainState === undefined ? null : STATUS_OF_STATE[escrowState(chainState)];
  if (fromChain !== null) return fromChain;
  if (apiStatus === 'awaiting_payment' && chainNow !== null && chainNow > offerExpiry) {
    return 'expired';
  }
  return apiStatus;
}

/** The deal's times and windows as `getDeal` returns them. */
export interface DealTimes {
  fundedAt: bigint;
  shippedAt: bigint;
  deliveredAt: bigint;
  shipWindow: number;
  deliveryWindow: number;
  inspectionWindow: number;
}

export interface DealDeadlines {
  /** The seller ships before this; from then on the buyer may cancel. */
  ship?: number | undefined;
  /** Delivery is due before this. */
  delivery?: number | undefined;
  /** The buyer inspects until this, then the keeper releases. */
  inspection?: number | undefined;
}

/** Deadlines in Unix seconds, for the stops the deal has reached. */
export function dealDeadlines(deal: DealTimes): DealDeadlines {
  return {
    ship: deal.fundedAt > 0n ? Number(deal.fundedAt) + deal.shipWindow : undefined,
    delivery: deal.shippedAt > 0n ? Number(deal.shippedAt) + deal.deliveryWindow : undefined,
    inspection:
      deal.deliveredAt > 0n ? Number(deal.deliveredAt) + deal.inspectionWindow : undefined,
  };
}
