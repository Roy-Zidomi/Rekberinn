/**
 * Display helpers for everything except money, which goes through `formatRupiah` and
 * `parseRupiah` in @rekberin/shared only.
 */

import { getAddress, isAddress } from 'viem';

/**
 * An address as people see it: EIP-55 checksummed, the way wallets show it (docs/02, Konvensi
 * data). The API and the database keep addresses in lowercase.
 */
export function displayAddress(address: string): string {
  return isAddress(address, { strict: false }) ? getAddress(address) : address;
}

/** `0xa0Ee…9720`: the start and the end of the checksummed address. */
export function shortAddress(address: string): string {
  const shown = displayAddress(address);
  return `${shown.slice(0, 6)}…${shown.slice(-4)}`;
}

/** `0x12ab…ef90` for hashes and ids. */
export function shortHash(hash: string): string {
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`;
}

const UNITS = [
  { seconds: 86_400, label: 'hari' },
  { seconds: 3_600, label: 'jam' },
  { seconds: 60, label: 'menit' },
  { seconds: 1, label: 'detik' },
] as const;

/**
 * A window length in words, at most two units: 300 -> `5 menit`, 5400 -> `1 jam 30 menit`,
 * 259200 -> `3 hari`.
 */
export function formatDuration(totalSeconds: number): string {
  let rest = Math.max(0, Math.floor(totalSeconds));
  const parts: string[] = [];
  for (const unit of UNITS) {
    const count = Math.floor(rest / unit.seconds);
    rest -= count * unit.seconds;
    if (count > 0) parts.push(`${String(count)} ${unit.label}`);
    if (parts.length === 2) break;
  }
  return parts.length === 0 ? '0 detik' : parts.join(' ');
}

/** Time left in a compact form for countdowns: `4:05`, `1 jam 12 mnt`, `2 hari 3 jam`. */
export function formatCountdown(totalSeconds: number): string {
  const rest = Math.max(0, Math.floor(totalSeconds));
  if (rest < 3_600) {
    const minutes = Math.floor(rest / 60);
    const seconds = rest % 60;
    return `${String(minutes)}:${String(seconds).padStart(2, '0')}`;
  }
  if (rest < 86_400) {
    return `${String(Math.floor(rest / 3_600))} jam ${String(Math.floor((rest % 3_600) / 60))} mnt`;
  }
  return `${String(Math.floor(rest / 86_400))} hari ${String(Math.floor((rest % 86_400) / 3_600))} jam`;
}

const DATE_TIME = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Jakarta',
});

const DATE = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Jakarta',
});

/** `17 Des, 10.42`, in Jakarta time. */
export function formatDateTime(date: Date): string {
  return DATE_TIME.format(date);
}

const DAY_MONTH = new Intl.DateTimeFormat('id-ID', {
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Jakarta',
});

const TIME = new Intl.DateTimeFormat('id-ID', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Jakarta',
});

/** `17 Des` over `18.37`: a stop of the route, on two lines that fit a narrow column. */
export function formatStamp(date: Date): string {
  return `${DAY_MONTH.format(date)}\n${TIME.format(date)}`;
}

/** `17 Des 2026`. */
export function formatDate(date: Date): string {
  return DATE.format(date);
}

/** Basis points as a percentage: 100 -> `1%`, 150 -> `1,5%`. */
export function formatBps(bps: number): string {
  return `${(bps / 100).toLocaleString('id-ID', { maximumFractionDigits: 2 })}%`;
}

/** A Unix timestamp in seconds, as the escrow stores times, to a Date. */
export function fromUnix(seconds: bigint | number): Date {
  return new Date(Number(seconds) * 1000);
}
