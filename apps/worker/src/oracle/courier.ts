/**
 * What the oracle asks a courier tracking service, and the answer in one shape whatever the
 * provider (docs/02-ARSITEKTUR.md, Alur 2). Each adapter maps its provider's statuses onto these.
 */
import type { CourierCode } from '@rekberin/shared';

/** The courier's view of a parcel, normalized across providers. */
export type CourierStatus =
  /** The courier does not know the tracking number, or not yet: new numbers appear late. */
  | 'not_found'
  /** Known and on its way: picked up, at a hub or out for delivery. */
  | 'in_transit'
  | 'delivered'
  /** The courier rejects the number outright. */
  | 'invalid';

export interface TrackingEvent {
  occurredAt: Date;
  /** The courier's own words, e.g. "Paket diproses di gudang sortir". */
  description: string;
  location?: string;
}

export interface TrackingResult {
  status: CourierStatus;
  /** When the courier created the waybill, if it says. */
  createdAt?: Date;
  /** The city the parcel is addressed to, as the courier writes it. */
  destinationCity?: string;
  /** When the courier recorded the delivery. */
  deliveredAt?: Date;
  /** The courier's history, oldest first. */
  events: TrackingEvent[];
}

/**
 * The provider could not answer: rate limits, timeouts, outages, an exhausted quota or a key it
 * refuses. Says nothing about the parcel, so the oracle simply checks again later.
 */
export class CourierUnavailableError extends Error {
  override name = 'CourierUnavailableError';
}

export interface CourierProvider {
  /** Short name for logs, e.g. `mock`. */
  readonly name: string;
  /** Looks a parcel up by courier and tracking number (resi). */
  track(courier: CourierCode, trackingNumber: string): Promise<TrackingResult>;
}
