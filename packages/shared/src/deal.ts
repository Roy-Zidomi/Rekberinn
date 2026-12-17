/**
 * Deal parameters checked off-chain, before the seller signs an offer. The contract enforces the
 * windows and the offer expiry again; the amount range and the photo rules are backend-only
 * (docs/01-PRD.md, "Parameter waktu dan biaya").
 */
import { MIDR_UNITS_PER_RUPIAH } from './constants.js';

/** Mirrors the `deal_category` enum of the database. */
export const DEAL_CATEGORIES = ['gadget', 'fashion', 'tiket', 'hobi', 'jasa', 'lainnya'] as const;

export type DealCategory = (typeof DEAL_CATEGORIES)[number];

/** Rp10.000, in mIDR base units. */
export const DEAL_AMOUNT_MIN = 10_000n * MIDR_UNITS_PER_RUPIAH;

/** Rp50.000.000, in mIDR base units. */
export const DEAL_AMOUNT_MAX = 50_000_000n * MIDR_UNITS_PER_RUPIAH;

/** Title length in characters, as the `deals.title` check counts them. */
export const DEAL_TITLE_LENGTH = { min: 3, max: 120 } as const;

/** Maximum description length in characters (`deals.description`). */
export const DEAL_DESCRIPTION_MAX_LENGTH = 5_000;

/** The seller's three windows, in seconds. */
export interface DealWindows {
  ship: number;
  delivery: number;
  inspection: number;
}

export interface DealTimeParams {
  /** Windows used when the seller does not choose their own. */
  defaultWindows: DealWindows;
  /** Bounds of each window: `minWindow` and `maxWindow` of the deployed escrow. */
  minWindow: number;
  maxWindow: number;
  /** How long a signed offer can be paid, in seconds; becomes `Offer.expiry`. */
  offerTtl: number;
  /** How long both parties may upload evidence once a dispute opens, in seconds (off-chain). */
  evidenceWindow: number;
  /** Pause between two courier checks of a shipped parcel by the oracle, in seconds. */
  trackingInterval: number;
}

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Values per mode. The default windows are the PRD's; `minWindow` and `maxWindow` match
 * `demoParams()` and `productionParams()` in contracts/script/Deploy.s.sol.
 */
export const DEAL_TIME_PARAMS = {
  demo: {
    defaultWindows: { ship: 5 * MINUTE, delivery: 10 * MINUTE, inspection: 5 * MINUTE },
    minWindow: MINUTE,
    maxWindow: 30 * DAY,
    offerTtl: HOUR,
    evidenceWindow: 3 * MINUTE,
    trackingInterval: 15,
  },
  production: {
    defaultWindows: { ship: 3 * DAY, delivery: 14 * DAY, inspection: 2 * DAY },
    minWindow: HOUR,
    maxWindow: 30 * DAY,
    offerTtl: 7 * DAY,
    evidenceWindow: DAY,
    trackingInterval: 30 * MINUTE,
  },
} as const satisfies Record<'demo' | 'production', DealTimeParams>;

/** The parameters for `DEMO_MODE`. */
export function dealTimeParams(demoMode: boolean): DealTimeParams {
  return demoMode ? DEAL_TIME_PARAMS.demo : DEAL_TIME_PARAMS.production;
}

/** At most 10 listing photos per deal (`deal_media.position` 0 to 9). */
export const DEAL_PHOTO_MAX_COUNT = 10;

/** Upper size of one listing photo: 10 MiB. */
export const DEAL_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

/** Mirrors the `deal_media.mime_type` check. */
export const DEAL_PHOTO_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export type DealPhotoMimeType = (typeof DEAL_PHOTO_MIME_TYPES)[number];
