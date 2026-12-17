import localFont from 'next/font/local';

/**
 * Instrument Sans for the interface, Geist Mono for codes, addresses and receipt lines. Both are
 * served from the app itself (Fontsource files), so builds need no network.
 */
export const sans = localFont({
  src: '../../node_modules/@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2',
  variable: '--font-instrument',
  weight: '400 700',
  display: 'swap',
});

export const mono = localFont({
  src: '../../node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2',
  variable: '--font-geist-mono',
  weight: '100 900',
  display: 'swap',
});
