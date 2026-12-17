'use client';

import { courierName } from '@rekberin/shared';
import { useConnection, useReadContract } from 'wagmi';

import { DealReceipt, type ReceiptLine } from '@/components/deal-receipt';
import { PhotoGallery } from '@/components/photo-gallery';
import { ButtonLink } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { ApiError } from '@/lib/api';
import type { PublicDealView } from '@/lib/api-schemas';
import { useChainNow } from '@/lib/chain-clock';
import { cx } from '@/lib/cx';
import { useChainDeal } from '@/lib/deal-chain';
import { usePublicDeal } from '@/lib/deal-queries';
import { CATEGORY_LABEL, routeSteps, STATUS_LABEL, STATUS_TONE } from '@/lib/deal-status';
import { errorMessage } from '@/lib/errors';
import { escrow } from '@/lib/escrow';
import { dealDeadlines, liveStatus, type DealDeadlines } from '@/lib/escrow-state';
import {
  formatBps,
  formatDate,
  formatDateTime,
  formatDuration,
  formatStamp,
  fromUnix,
  shortAddress,
  shortHash,
} from '@/lib/format';

import { DealActions } from './deal-actions';
import { TrackingTimeline, type TrackingPhase } from './tracking-timeline';

export function DealScreenSkeleton() {
  return (
    <div
      aria-hidden
      className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-10"
    >
      <div className="h-[640px] rounded-card border border-line bg-card" />
      <div className="h-72 rounded-card border border-line bg-card" />
    </div>
  );
}

export function DealScreen({ code }: { code: string }) {
  const deal = usePublicDeal(code, 4_000);
  if (deal.isPending) return <DealScreenSkeleton />;
  if (deal.isError) {
    const missing = deal.error instanceof ApiError && deal.error.status === 404;
    return (
      <div className="flex max-w-xl flex-col gap-4">
        <h1 className="text-[28px] font-medium leading-tight text-ink">
          {missing ? 'Transaksi tidak ditemukan' : 'Transaksi belum bisa dimuat'}
        </h1>
        <Notice tone={missing ? 'info' : 'bad'}>
          {missing
            ? 'Tautannya mungkin salah ketik, atau penjual belum menerbitkannya.'
            : errorMessage(deal.error)}
        </Notice>
        <ButtonLink href="/" variant="secondary" className="self-start">
          Ke beranda
        </ButtonLink>
      </div>
    );
  }
  return <DealLoaded view={deal.data} />;
}

function stamp(seconds: bigint): string | undefined {
  return seconds > 0n ? formatStamp(fromUnix(seconds)) : undefined;
}

function DealLoaded({ view }: { view: PublicDealView }) {
  const { address } = useConnection();
  const chain = useChainDeal(view.onchainDealId);
  const chainNow = useChainNow();
  const currentFee = useReadContract({ ...escrow, functionName: 'feeBps' });

  const onchain = chain.data !== undefined && chain.data.state !== 0 ? chain.data : null;
  const status = liveStatus(
    view.status,
    chain.data?.state,
    Date.parse(view.offerExpiresAt) / 1000,
    chainNow,
  );
  const deadlines: DealDeadlines = onchain === null ? {} : dealDeadlines(onchain);
  const feeBps = onchain?.feeBps ?? currentFee.data;
  const buyer = onchain === null ? view.buyerAddress : onchain.buyer.toLowerCase();
  const viewer = address?.toLowerCase();
  const you = (party: string | null) => (party !== null && party === viewer ? ' (kamu)' : '');

  const lines: ReceiptLine[] = [
    {
      label: 'Penjual',
      value: `${shortAddress(view.sellerAddress)}${you(view.sellerAddress)}`,
      mono: true,
    },
    {
      label: 'Pembeli',
      value:
        buyer !== null
          ? `${shortAddress(buyer)}${you(buyer)}`
          : view.offerBuyerAddress !== null
            ? `Khusus ${shortAddress(view.offerBuyerAddress)}${you(view.offerBuyerAddress)}`
            : 'Belum ada',
      mono: buyer !== null || view.offerBuyerAddress !== null,
    },
    {
      label: 'Batas kirim',
      value:
        deadlines.ship === undefined
          ? `${formatDuration(view.windows.ship)} setelah dibayar`
          : formatDateTime(fromUnix(deadlines.ship)),
    },
    {
      label: 'Batas sampai',
      value:
        deadlines.delivery === undefined
          ? `${formatDuration(view.windows.delivery)} setelah dikirim`
          : formatDateTime(fromUnix(deadlines.delivery)),
    },
    {
      label: 'Waktu cek barang',
      value:
        deadlines.inspection === undefined
          ? `${formatDuration(view.windows.inspection)} setelah sampai`
          : `Sampai ${formatDateTime(fromUnix(deadlines.inspection))}`,
    },
    ...(view.shipment === null
      ? []
      : [
          {
            label: 'Kurir',
            value: `${courierName(view.shipment.courierCode)} · ${view.shipment.trackingNumber}`,
            mono: true,
          },
          ...(view.shipment.destinationCity === null
            ? []
            : [{ label: 'Kota tujuan', value: view.shipment.destinationCity }]),
        ]),
    {
      label: 'Biaya',
      value: feeBps === undefined ? '–' : `${formatBps(feeBps)} dari penjual`,
    },
    { label: 'Hash syarat', value: shortHash(view.termsHash), mono: true },
  ];

  // Tracking starts once the escrow records the shipment; the parties see it, no one else.
  const tracked =
    view.shipment !== null && view.shipment.status !== 'registered' ? view.shipment : null;
  // The escrow sets deliveredAt only for a Delivered attestation, and the page reads the chain
  // before the indexer catches up, so both sources count.
  const trackingPhase: TrackingPhase =
    tracked?.status === 'delivered' || (onchain !== null && onchain.deliveredAt > 0n)
      ? 'delivered'
      : status === 'shipped'
        ? 'tracking'
        : 'stopped';

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-10">
      <DealReceipt
        className="animate-rise lg:col-start-1 lg:row-start-1"
        category={CATEGORY_LABEL[view.category]}
        code={view.publicCode}
        status={{ tone: STATUS_TONE[status], label: STATUS_LABEL[status] }}
        title={view.title}
        amount={view.amount}
        steps={routeSteps(status, {
          funded: onchain === null ? undefined : stamp(onchain.fundedAt),
          shipped: onchain === null ? undefined : stamp(onchain.shippedAt),
          delivered: onchain === null ? undefined : stamp(onchain.deliveredAt),
        })}
        lines={lines}
        media={<PhotoGallery photos={view.photos} title={view.title} />}
      />

      <aside
        className={cx(
          'flex flex-col gap-4 lg:sticky lg:top-20 lg:col-start-2 lg:row-start-1',
          tracked === null ? 'lg:row-span-2' : 'lg:row-span-3',
        )}
      >
        <DealActions
          view={view}
          status={status}
          chain={onchain}
          deadlines={deadlines}
          chainNow={chainNow}
        />
        <section
          aria-labelledby="risk-title"
          className="rounded-card border border-dashed border-line-strong px-5 py-4"
        >
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="risk-title" className="text-sm font-medium text-ink">
              Skor risiko
            </h2>
            <span className="font-mono text-caption text-ink-mute">–/100</span>
          </div>
          <p className="mt-1 text-caption text-ink-mute">
            Belum tersedia. Nantinya skor 0–100 dan tiga alasan teratasnya tampil di sini sebelum
            kamu membayar.
          </p>
        </section>
      </aside>

      {tracked === null ? null : (
        <TrackingTimeline
          shipment={tracked}
          phase={trackingPhase}
          className="lg:col-start-1 lg:row-start-2"
        />
      )}

      <section
        aria-labelledby="description-title"
        className={cx(
          'rounded-card border border-line bg-card px-5 py-5 sm:px-6 lg:col-start-1',
          tracked === null ? 'lg:row-start-2' : 'lg:row-start-3',
        )}
      >
        <h2 id="description-title" className="text-sm font-medium text-ink">
          Deskripsi dari penjual
        </h2>
        <p className="mt-2 whitespace-pre-line text-ink-soft">{view.description}</p>
        <p className="mt-4 text-caption text-ink-mute">
          Dibuat {formatDate(new Date(view.createdAt))}. Judul, deskripsi, dan foto terkunci di hash
          syarat; harga dan batas waktu tercatat di penawaran yang ditandatangani penjual.
        </p>
      </section>
    </div>
  );
}
