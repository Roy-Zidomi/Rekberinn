import Link from 'next/link';
import { Suspense } from 'react';

import { MobileMenu } from '@/components/mobile-menu';
import { NavLinks, NavList } from '@/components/nav-links';
import { NotificationBell } from '@/components/notification-bell';
import { WalletControl } from '@/components/wallet-control';

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-20 border-b border-line bg-page">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-2 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2 rounded-control py-1 pr-1">
          <span className="text-[17px] font-semibold leading-none">Rekberin</span>
          <span className="rounded-[5px] border border-line-strong px-1.5 font-mono text-[11px] leading-[18px] text-ink-mute">
            testnet
          </span>
        </Link>
        <nav aria-label="Utama" className="ml-4 hidden items-center gap-1 md:flex">
          <Suspense fallback={<NavList />}>
            <NavLinks />
          </Suspense>
        </nav>
        <div className="ml-auto flex items-center gap-1.5">
          <NotificationBell />
          <WalletControl />
          <MobileMenu />
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-1 px-4 py-6 text-caption text-ink-mute sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p>Rekberin berjalan di testnet. mIDR adalah token uji tanpa nilai.</p>
        <p className="font-mono">Dana dipegang smart contract, bukan rekening</p>
      </div>
    </footer>
  );
}
