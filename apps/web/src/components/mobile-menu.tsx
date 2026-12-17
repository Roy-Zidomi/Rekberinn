'use client';

import { Menu, X } from 'lucide-react';
import { Suspense, useCallback, useRef, useState } from 'react';

import { NavLinks, NavList } from '@/components/nav-links';
import { useDismiss } from '@/components/ui/use-dismiss';

/** The main links behind one button on small screens. */
export function MobileMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
  }, []);
  useDismiss(ref, open, close);

  return (
    <div ref={ref} className="relative md:hidden">
      <button
        type="button"
        aria-label={open ? 'Tutup menu' : 'Buka menu'}
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="flex size-8 items-center justify-center rounded-control text-ink-soft transition-colors duration-150 ease-out hover:bg-raised hover:text-ink"
      >
        {open ? (
          <X aria-hidden className="size-[18px]" strokeWidth={1.5} />
        ) : (
          <Menu aria-hidden className="size-[18px]" strokeWidth={1.5} />
        )}
      </button>
      {open ? (
        <nav
          aria-label="Utama"
          className="absolute right-0 top-[calc(100%+8px)] z-30 flex w-56 animate-rise flex-col gap-0.5 rounded-card border border-line bg-card p-2 shadow-float"
        >
          <Suspense fallback={<NavList onNavigate={close} />}>
            <NavLinks onNavigate={close} />
          </Suspense>
        </nav>
      ) : null}
    </div>
  );
}
