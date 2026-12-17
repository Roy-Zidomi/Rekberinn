/** The three time windows a seller sets, as a number and a unit in the form. */
import type { DealWindows } from '@rekberin/shared';

import { formatDuration } from './format';

export const WINDOW_UNITS = {
  menit: 60,
  jam: 3_600,
  hari: 86_400,
} as const;

export type WindowUnit = keyof typeof WINDOW_UNITS;
export type WindowName = keyof DealWindows;

export interface WindowInput {
  amount: string;
  unit: WindowUnit;
}

export const WINDOW_FIELDS: { name: WindowName; label: string; hint: string }[] = [
  {
    name: 'ship',
    label: 'Batas kirim',
    hint: 'Sejak dibayar. Lewat dari ini, pembeli bisa membatalkan dan uangnya kembali utuh.',
  },
  {
    name: 'delivery',
    label: 'Batas sampai',
    hint: 'Sejak dikirim. Paket yang tidak sampai dalam waktu ini bisa disengketakan.',
  },
  {
    name: 'inspection',
    label: 'Waktu cek barang',
    hint: 'Sejak paket sampai. Tanpa keluhan, dana cair ke penjual saat waktunya habis.',
  },
];

/** The largest unit that divides the window evenly: 300 -> 5 menit, 259200 -> 3 hari. */
export function splitWindow(seconds: number): WindowInput {
  if (seconds % WINDOW_UNITS.hari === 0) {
    return { amount: String(seconds / WINDOW_UNITS.hari), unit: 'hari' };
  }
  if (seconds % WINDOW_UNITS.jam === 0) {
    return { amount: String(seconds / WINDOW_UNITS.jam), unit: 'jam' };
  }
  return { amount: String(Math.round(seconds / WINDOW_UNITS.menit)), unit: 'menit' };
}

/** Seconds, or null when the amount is not a whole number above zero. */
export function windowSeconds(input: WindowInput): number | null {
  if (!/^\d{1,6}$/.test(input.amount.trim())) return null;
  const amount = Number(input.amount.trim());
  return amount > 0 ? amount * WINDOW_UNITS[input.unit] : null;
}

export function windowBoundsText(minWindow: number, maxWindow: number): string {
  return `Antara ${formatDuration(minWindow)} dan ${formatDuration(maxWindow)}`;
}
