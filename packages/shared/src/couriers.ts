/**
 * Couriers a seller can pick when entering a tracking number (resi). The code goes into
 * `shipments.courier_code` and into the `trackingHash` message; the name is what people see.
 * The oracle's `CourierProvider` (phase 5) tracks parcels by these codes.
 */
export const COURIERS = [
  { code: 'jne', name: 'JNE' },
  { code: 'jnt', name: 'J&T Express' },
  { code: 'sicepat', name: 'SiCepat' },
  { code: 'anteraja', name: 'AnterAja' },
  { code: 'spx', name: 'SPX Express' },
  { code: 'pos', name: 'Pos Indonesia' },
  { code: 'tiki', name: 'TIKI' },
  { code: 'ninja', name: 'Ninja Xpress' },
  { code: 'lion', name: 'Lion Parcel' },
  { code: 'idexpress', name: 'ID Express' },
] as const;

export type CourierCode = (typeof COURIERS)[number]['code'];

export const COURIER_CODES = COURIERS.map((courier) => courier.code) as [
  CourierCode,
  ...CourierCode[],
];

/** The display name of a courier code, or the code itself for one this list does not know. */
export function courierName(code: string): string {
  return COURIERS.find((courier) => courier.code === code)?.name ?? code;
}

/**
 * Tracking numbers as couriers print them: letters, digits and hyphens, 6 to 40 characters.
 * Demo parcels use the `DEMO-OK-`, `DEMO-LOST-` and `DEMO-INVALID-` prefixes (phase 5).
 */
export const TRACKING_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{4,38}[A-Za-z0-9]$/;
