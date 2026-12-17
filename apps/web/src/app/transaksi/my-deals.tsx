'use client';

import { formatRupiah } from '@rekberin/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { StatusTag } from '@/components/deal-receipt';
import { ButtonLink } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { WalletGate } from '@/components/wallet-gate';
import { api } from '@/lib/api';
import type { MyDeal, Session } from '@/lib/api-schemas';
import { cx } from '@/lib/cx';
import { CATEGORY_LABEL, STATUS_LABEL, STATUS_TONE } from '@/lib/deal-status';
import { errorMessage } from '@/lib/errors';
import { formatDate } from '@/lib/format';

type Role = 'seller' | 'buyer';

const FILTERS: { role: Role | undefined; label: string }[] = [
  { role: undefined, label: 'Semua' },
  { role: 'seller', label: 'Dijual' },
  { role: 'buyer', label: 'Dibeli' },
];

export function MyDeals() {
  return (
    <WalletGate purpose="melihat transaksimu">
      {(session) => <DealList session={session} />}
    </WalletGate>
  );
}

function DealList({ session }: { session: Session }) {
  const [role, setRole] = useState<Role | undefined>(undefined);
  const deals = useQuery({
    queryKey: ['my-deals', session.user.id, role ?? 'all'],
    queryFn: () => api.myDeals(role),
    refetchInterval: 10_000,
  });

  return (
    <div className="flex flex-col gap-4">
      <div
        role="group"
        aria-label="Tampilkan"
        className="inline-flex self-start rounded-control border border-line bg-card p-1"
      >
        {FILTERS.map((filter) => (
          <button
            key={filter.label}
            type="button"
            aria-pressed={role === filter.role}
            onClick={() => {
              setRole(filter.role);
            }}
            className={cx(
              'h-8 rounded-[6px] px-3 text-sm transition-colors duration-150 ease-out',
              role === filter.role ? 'bg-ink text-white' : 'text-ink-soft hover:text-ink',
            )}
          >
            {filter.label}
          </button>
        ))}
      </div>

      {deals.isPending ? (
        <div aria-hidden className="overflow-hidden rounded-card border border-line bg-card">
          {[0, 1, 2].map((row) => (
            <div key={row} className="flex items-center gap-4 border-line px-5 py-4 [&+&]:border-t">
              <div className="flex-1">
                <div className="h-4 w-1/2 rounded-[4px] bg-raised" />
                <div className="mt-2 h-3 w-1/3 rounded-[4px] bg-raised" />
              </div>
              <div className="h-4 w-24 rounded-[4px] bg-raised" />
            </div>
          ))}
        </div>
      ) : deals.isError ? (
        <Notice tone="bad">{errorMessage(deals.error)}</Notice>
      ) : deals.data.deals.length === 0 ? (
        <div className="rounded-card border border-dashed border-line-strong px-6 py-12 text-center">
          <p className="font-medium text-ink">Belum ada transaksi</p>
          <p className="mt-1 text-caption text-ink-mute">
            {role === 'buyer'
              ? 'Transaksi yang kamu bayar muncul di sini.'
              : 'Buat tautan rekber pertamamu, lalu bagikan ke pembeli.'}
          </p>
          {role === 'buyer' ? null : (
            <ButtonLink href="/jual" className="mt-5">
              Buat tautan rekber
            </ButtonLink>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-card">
          {deals.data.deals.map((deal) => (
            <li key={deal.id}>
              <DealRow deal={deal} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DealRow({ deal }: { deal: MyDeal }) {
  const draft = deal.status === 'draft';
  const content = (
    <>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-ink">{deal.title}</p>
        <p className="mt-1 text-caption text-ink-mute">
          {CATEGORY_LABEL[deal.category]} · <span className="font-mono">{deal.publicCode}</span> ·{' '}
          {deal.role === 'seller' ? 'Kamu jual' : 'Kamu beli'} ·{' '}
          {formatDate(new Date(deal.createdAt))}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <p className="font-medium tabular-nums text-ink">{formatRupiah(deal.amount)}</p>
        <StatusTag
          tone={STATUS_TONE[deal.status]}
          label={draft ? 'Draf, belum diterbitkan' : STATUS_LABEL[deal.status]}
        />
      </div>
      {draft ? (
        <span aria-hidden className="w-4 shrink-0" />
      ) : (
        <ChevronRight
          aria-hidden
          className="mt-0.5 size-4 shrink-0 self-center text-ink-mute"
          strokeWidth={1.5}
        />
      )}
    </>
  );
  if (draft) return <div className="flex items-start gap-4 px-5 py-4">{content}</div>;
  return (
    <Link
      href={`/d/${deal.publicCode}`}
      className="flex items-start gap-4 px-5 py-4 transition-colors duration-150 ease-out hover:bg-raised focus-visible:bg-raised"
    >
      {content}
    </Link>
  );
}
