'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cx } from '@/lib/cx';

export const NAV_ITEMS = [
  { href: '/jual', label: 'Buat tautan' },
  { href: '/transaksi', label: 'Transaksi' },
  { href: '/saldo', label: 'Saldo' },
] as const;

const LINK =
  'rounded-control px-3 py-1.5 text-sm transition-colors duration-150 ease-out hover:bg-raised hover:text-ink';

/** The main links, with the current section marked. Reads the URL, so render it in Suspense. */
export function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return <NavList current={pathname} onNavigate={onNavigate} />;
}

/** The same links without a current section: the fallback while the URL is unknown. */
export function NavList({
  current = null,
  onNavigate,
}: {
  current?: string | null;
  onNavigate?: (() => void) | undefined;
}) {
  return (
    <>
      {NAV_ITEMS.map((item) => {
        const active = current?.startsWith(item.href) === true;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? 'page' : undefined}
            className={cx(LINK, active ? 'bg-raised text-ink' : 'text-ink-soft')}
          >
            {item.label}
          </Link>
        );
      })}
    </>
  );
}
