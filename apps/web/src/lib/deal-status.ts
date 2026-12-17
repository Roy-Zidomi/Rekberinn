/**
 * How a deal's status reads in the interface: labels, tones and the courier route the parcel
 * travels (Dibayar, Dikirim, Sampai, Selesai).
 */
import type { DealCategory } from '@rekberin/shared';

import type { DealStatus } from './api-schemas';

export const STATUS_LABEL: Record<DealStatus, string> = {
  draft: 'Draf',
  awaiting_payment: 'Menunggu pembayaran',
  expired: 'Kedaluwarsa',
  cancelled: 'Dibatalkan',
  funded: 'Dana diamankan',
  shipped: 'Dikirim',
  delivered: 'Diterima pembeli',
  disputed: 'Sengketa',
  ruled: 'Diputus Wasit',
  panel_review: 'Ditinjau panel',
  released: 'Selesai',
  refunded: 'Dana dikembalikan',
  resolved: 'Selesai dibagi',
};

export type StatusTone = 'quiet' | 'live' | 'ok' | 'bad';

export const STATUS_TONE: Record<DealStatus, StatusTone> = {
  draft: 'quiet',
  awaiting_payment: 'live',
  expired: 'quiet',
  cancelled: 'quiet',
  funded: 'live',
  shipped: 'live',
  delivered: 'live',
  disputed: 'bad',
  ruled: 'bad',
  panel_review: 'bad',
  released: 'ok',
  refunded: 'quiet',
  resolved: 'quiet',
};

export const CATEGORY_LABEL: Record<DealCategory, string> = {
  gadget: 'Gadget',
  fashion: 'Fashion',
  tiket: 'Tiket',
  hobi: 'Hobi',
  jasa: 'Jasa',
  lainnya: 'Lainnya',
};

export type RouteStepState = 'done' | 'current' | 'todo';

export interface RouteStep {
  label: string;
  state: RouteStepState;
  /** When the step happened, already formatted. */
  time?: string | undefined;
  /** The deal left the route here, e.g. with a refund. */
  alternate?: boolean;
}

/** When the deal passed each stop, from the escrow, already formatted. */
export interface RouteTimes {
  funded?: string | undefined;
  shipped?: string | undefined;
  delivered?: string | undefined;
  closed?: string | undefined;
}

const STOPS = ['Dibayar', 'Dikirim', 'Sampai', 'Selesai'] as const;

/** Stops passed by a deal still on the route. */
const ON_ROUTE: Partial<Record<DealStatus, number>> = {
  awaiting_payment: 0,
  funded: 1,
  shipped: 2,
  delivered: 3,
  released: 4,
};

/** The last stop of a deal that left the route, and whether it is final. */
const OFF_ROUTE: Partial<Record<DealStatus, { label: string; final: boolean }>> = {
  refunded: { label: 'Dikembalikan', final: true },
  resolved: { label: 'Dibagi', final: true },
  disputed: { label: 'Sengketa', final: false },
  ruled: { label: 'Diputus', final: false },
  panel_review: { label: 'Banding', final: false },
};

/**
 * The four stops of the route for a status. A refund or a dispute replaces the last stop, and
 * the stops before it show how far the parcel got.
 */
export function routeSteps(status: DealStatus, times: RouteTimes = {}): RouteStep[] {
  const stamps = [times.funded, times.shipped, times.delivered, times.closed];
  const off = OFF_ROUTE[status];
  const passed =
    off === undefined
      ? (ON_ROUTE[status] ?? 0)
      : times.delivered !== undefined
        ? 3
        : times.shipped !== undefined
          ? 2
          : 1;
  const closed = status === 'expired' || status === 'cancelled';

  const steps: RouteStep[] = STOPS.map((label, index) => {
    if (index < passed) return { label, state: 'done', time: stamps[index] };
    const current = off === undefined && !closed && index === passed;
    return { label, state: current ? 'current' : 'todo' };
  });
  if (off !== undefined) {
    steps[3] = {
      label: off.label,
      state: off.final ? 'done' : 'current',
      time: off.final ? times.closed : undefined,
      alternate: true,
    };
  }
  return steps;
}
