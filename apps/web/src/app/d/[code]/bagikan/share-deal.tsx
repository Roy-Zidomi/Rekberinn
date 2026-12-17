'use client';

import { formatRupiah } from '@rekberin/shared';
import { Check, Copy, MessageCircle, Share2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { DealReceipt } from '@/components/deal-receipt';
import { Button, ButtonLink, buttonClass } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { ApiError } from '@/lib/api';
import { CATEGORY_LABEL, routeSteps, STATUS_LABEL, STATUS_TONE } from '@/lib/deal-status';
import { usePublicDeal } from '@/lib/deal-queries';
import { errorMessage } from '@/lib/errors';
import { formatDateTime, shortAddress } from '@/lib/format';
import { useBrowserValue } from '@/lib/use-browser-value';

export function ShareDealSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-6">
      <div className="h-8 w-2/3 rounded-control bg-raised" />
      <div className="h-14 rounded-card border border-line bg-card" />
      <div className="h-96 rounded-card border border-line bg-card" />
    </div>
  );
}

const readOrigin = () => window.location.origin;
const readCanShare = () => 'share' in navigator;

export function ShareDeal({ code }: { code: string }) {
  const deal = usePublicDeal(code);
  const origin = useBrowserValue(readOrigin, '');
  const canShare = useBrowserValue(readCanShare, false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, 2_000);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  if (deal.isPending) return <ShareDealSkeleton />;
  if (deal.isError) {
    const missing = deal.error instanceof ApiError && deal.error.status === 404;
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-[28px] font-medium leading-tight text-ink">
          {missing ? 'Tautan tidak ditemukan' : 'Tautan belum bisa dimuat'}
        </h1>
        <Notice tone={missing ? 'info' : 'bad'}>
          {missing ? 'Periksa lagi kodenya, atau buat tautan baru.' : errorMessage(deal.error)}
        </Notice>
        <ButtonLink href="/jual" variant="secondary" className="self-start">
          Buat tautan
        </ButtonLink>
      </div>
    );
  }

  const view = deal.data;
  const url = `${origin}/d/${view.publicCode}`;
  const payable = view.status === 'awaiting_payment';
  const message = `${view.title}, ${formatRupiah(view.amount)}. Bayar lewat Rekberin: uangmu ditahan di escrow sampai barangnya kamu terima.\n${url}`;
  const cover = view.photos[0];

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyFailed(false);
      setCopied(true);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="animate-rise">
        <span className="flex size-10 items-center justify-center rounded-full bg-ok-wash text-ok">
          <Check aria-hidden className="size-5" strokeWidth={2} />
        </span>
        <h1 className="mt-4 text-[28px] font-medium leading-tight text-ink">
          {payable ? 'Tautan siap dibagikan' : 'Tautan ini sudah tidak menunggu pembayaran'}
        </h1>
        <p className="mt-2 text-ink-soft">
          {payable
            ? `Kirim tautan ini ke pembeli lewat chat. Penawaran berlaku sampai ${formatDateTime(new Date(view.offerExpiresAt))}; setelah itu buat tautan baru.`
            : `Statusnya sekarang ${STATUS_LABEL[view.status].toLowerCase()}. Lihat detailnya di halaman transaksi.`}
        </p>
      </header>

      {payable ? (
        <section aria-label="Tautan" className="flex flex-col gap-3">
          <div className="flex items-center gap-2 rounded-card border border-line-strong bg-card p-1.5 pl-4">
            <span className="min-w-0 flex-1 truncate font-mono text-sm text-ink" title={url}>
              {url}
            </span>
            <Button
              variant={copied ? 'secondary' : 'primary'}
              icon={
                copied ? (
                  <Check aria-hidden className="size-4 text-ok" strokeWidth={2} />
                ) : (
                  <Copy aria-hidden className="size-4" strokeWidth={1.5} />
                )
              }
              onClick={() => {
                void copyLink();
              }}
            >
              {copied ? 'Tersalin' : 'Salin'}
            </Button>
          </div>
          {copyFailed ? (
            <Notice tone="bad">Browser menolak menyalin. Pilih tautannya lalu salin manual.</Notice>
          ) : null}
          <div className="flex flex-col gap-2 sm:flex-row">
            <a
              href={`https://wa.me/?text=${encodeURIComponent(message)}`}
              target="_blank"
              rel="noreferrer"
              className={buttonClass('secondary', 'md', 'sm:flex-1')}
            >
              <MessageCircle aria-hidden className="size-4" strokeWidth={1.5} />
              Kirim lewat WhatsApp
            </a>
            {canShare ? (
              <Button
                variant="secondary"
                className="sm:flex-1"
                icon={<Share2 aria-hidden className="size-4" strokeWidth={1.5} />}
                onClick={() => {
                  navigator.share({ title: view.title, text: message }).catch(() => undefined);
                }}
              >
                Bagikan
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}

      <DealReceipt
        category={CATEGORY_LABEL[view.category]}
        code={view.publicCode}
        status={{ tone: STATUS_TONE[view.status], label: STATUS_LABEL[view.status] }}
        title={view.title}
        amount={view.amount}
        steps={routeSteps(view.status)}
        lines={[
          { label: 'Penjual', value: shortAddress(view.sellerAddress), mono: true },
          {
            label: 'Pembeli',
            value:
              view.offerBuyerAddress === null
                ? 'Siapa pun yang punya tautan'
                : shortAddress(view.offerBuyerAddress),
            mono: view.offerBuyerAddress !== null,
          },
          { label: 'Berlaku sampai', value: formatDateTime(new Date(view.offerExpiresAt)) },
        ]}
        media={
          cover === undefined ? undefined : (
            // Presigned storage URLs, which next/image would have to proxy.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover.url} alt="" className="aspect-[4/3] w-full object-cover" />
          )
        }
      />

      <nav aria-label="Langkah berikutnya" className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <Link
          href={`/d/${view.publicCode}`}
          className="text-ink underline decoration-line-strong underline-offset-4 transition-colors duration-150 ease-out hover:decoration-ink"
        >
          Buka halaman transaksi
        </Link>
        <Link
          href="/jual"
          className="text-ink-soft underline decoration-line-strong underline-offset-4 transition-colors duration-150 ease-out hover:text-ink hover:decoration-ink"
        >
          Buat tautan lain
        </Link>
      </nav>
    </div>
  );
}
