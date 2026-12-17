/**
 * Judges a courier's answer for one shipment (docs/02-ARSITEKTUR.md, Alur 2): delivered, invalid
 * or not yet. An invalid verdict opens a dispute on chain by itself, so doubt always means not
 * yet, and a check runs only when both of its sides are known.
 */
import type { TrackingResult } from './courier.js';

export type InvalidShipmentReason =
  /** The courier rejects the tracking number. */
  | 'rejected_by_courier'
  /** The courier created the waybill before the buyer paid, so it belongs to another parcel. */
  | 'created_before_funding'
  /** The parcel goes to another city than the one the seller entered with the resi. */
  | 'destination_mismatch';

export type Verdict =
  | { outcome: 'pending' }
  | { outcome: 'delivered'; observedAt: Date }
  | { outcome: 'invalid'; reason: InvalidShipmentReason; observedAt: Date };

export interface ShipmentFacts {
  /** When the deal was funded, as the chain recorded it. */
  fundedAt: Date | null;
  /** The destination city the seller entered with the resi, if any. */
  destinationCity: string | null;
  /** When the oracle asked the courier. */
  checkedAt: Date;
}

/**
 * How much older than the funding a waybill may look and still count as made for this deal.
 * Courier times carry no time zone and clocks drift, while a waybill reused from an earlier
 * parcel is usually days old.
 */
export const CREATION_TOLERANCE_MS = 3 * 60 * 60 * 1_000;

export function judgeShipment(result: TrackingResult, facts: ShipmentFacts): Verdict {
  const invalid = (reason: InvalidShipmentReason): Verdict => ({
    outcome: 'invalid',
    reason,
    observedAt: facts.checkedAt,
  });

  if (result.status === 'invalid') return invalid('rejected_by_courier');
  if (result.status === 'not_found') return { outcome: 'pending' };
  if (
    facts.fundedAt !== null &&
    result.createdAt !== undefined &&
    result.createdAt.getTime() < facts.fundedAt.getTime() - CREATION_TOLERANCE_MS
  ) {
    return invalid('created_before_funding');
  }
  if (
    facts.destinationCity !== null &&
    result.destinationCity !== undefined &&
    !sameCity(facts.destinationCity, result.destinationCity)
  ) {
    return invalid('destination_mismatch');
  }
  if (result.status === 'delivered') {
    return { outcome: 'delivered', observedAt: result.deliveredAt ?? facts.checkedAt };
  }
  return { outcome: 'pending' };
}

/** Words that say what kind of place it is, or where in it, rather than which one. */
const NOT_A_NAME = new Set([
  'kota',
  'kab',
  'kabupaten',
  'kotamadya',
  'kodya',
  'kec',
  'kecamatan',
  'kel',
  'kelurahan',
  'desa',
  'adm',
  'administrasi',
  'prov',
  'provinsi',
  'dki',
  'daerah',
  'khusus',
  'istimewa',
  'ibukota',
  'utara',
  'selatan',
  'barat',
  'timur',
  'tengah',
  'pusat',
  'raya',
]);

/** The words of a place that name it: lowercase, without punctuation, kinds or directions. */
export function placeNames(place: string): string[] {
  return place
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3 && !NOT_A_NAME.has(word));
}

/**
 * Whether two ways of writing a destination can mean the same city: some name of one appears in
 * the other, whatever the spacing (`Palangkaraya` and `PALANGKA RAYA`). Lenient on purpose, since
 * the seller types one and the courier writes the other; true when either has no name at all.
 */
export function sameCity(entered: string, reported: string): boolean {
  const a = placeNames(entered);
  const b = placeNames(reported);
  if (a.length === 0 || b.length === 0) return true;
  const joinedA = a.join('');
  const joinedB = b.join('');
  return a.some((name) => joinedB.includes(name)) || b.some((name) => joinedA.includes(name));
}
