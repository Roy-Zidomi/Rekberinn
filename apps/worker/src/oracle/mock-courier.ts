/**
 * The demo courier (docs/02-ARSITEKTUR.md, Alur 2): the prefix of the tracking number decides the
 * outcome. `DEMO-OK-…` arrives 60 seconds after the oracle first asks about it, `DEMO-LOST-…`
 * never arrives, and `DEMO-INVALID-…` is rejected at once. It knows no other number.
 *
 * The first time it sees a number is kept in memory, so a restarted worker starts that parcel's
 * journey again. That is fine for demo parcels, and it needs no storage of its own. It does not
 * say when the waybill was made or where it goes, so the oracle's age and city checks skip it:
 * its first event is the oracle's first question, which comes after the funding anyway.
 */
import type { CourierCode } from '@rekberin/shared';

import type { CourierProvider, TrackingEvent, TrackingResult } from './courier.js';

export interface MockCourierOptions {
  /** How long a `DEMO-OK` parcel takes to arrive. Defaults to 60 seconds. */
  deliverAfterMs?: number;
  /** The clock, for tests. */
  now?: () => Date;
}

const DEFAULT_DELIVER_AFTER_MS = 60_000;

/** The journey of a demo parcel, as fractions of the time it takes to arrive. */
const JOURNEY = [
  { at: 0, description: 'Paket diterima di gerai pengirim' },
  { at: 1 / 3, description: 'Paket diproses di gudang sortir' },
  { at: 2 / 3, description: 'Paket dibawa kurir ke alamat tujuan' },
] as const;

const DELIVERED = 'Paket diterima oleh penerima';

export class MockCourierProvider implements CourierProvider {
  readonly name = 'mock';
  private readonly deliverAfterMs: number;
  private readonly now: () => Date;
  private readonly firstSeen = new Map<string, Date>();

  constructor(options: MockCourierOptions = {}) {
    this.deliverAfterMs = options.deliverAfterMs ?? DEFAULT_DELIVER_AFTER_MS;
    this.now = options.now ?? (() => new Date());
  }

  track(courier: CourierCode, trackingNumber: string): Promise<TrackingResult> {
    const number = trackingNumber.toUpperCase();
    const now = this.now();
    if (number.startsWith('DEMO-INVALID-')) {
      return Promise.resolve({
        status: 'invalid',
        events: [{ occurredAt: now, description: 'Nomor resi tidak terdaftar di kurir' }],
      });
    }
    const lost = number.startsWith('DEMO-LOST-');
    if (!lost && !number.startsWith('DEMO-OK-')) {
      return Promise.resolve({ status: 'not_found', events: [] });
    }

    const key = `${courier}:${number}`;
    const since = this.firstSeen.get(key) ?? now;
    this.firstSeen.set(key, since);
    const elapsed = now.getTime() - since.getTime();
    const stepAt = (fraction: number) => new Date(since.getTime() + fraction * this.deliverAfterMs);

    // A lost parcel stops at the sorting hub and never moves again.
    const journey = lost ? JOURNEY.slice(0, 2) : JOURNEY;
    const events: TrackingEvent[] = journey
      .filter((step) => elapsed >= step.at * this.deliverAfterMs)
      .map((step) => ({ occurredAt: stepAt(step.at), description: step.description }));
    if (!lost && elapsed >= this.deliverAfterMs) {
      const deliveredAt = stepAt(1);
      events.push({ occurredAt: deliveredAt, description: DELIVERED });
      return Promise.resolve({ status: 'delivered', deliveredAt, events });
    }
    return Promise.resolve({ status: 'in_transit', events });
  }
}
