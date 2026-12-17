'use client';

import { courierName, formatRupiah } from '@rekberin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useConfig } from 'wagmi';

import { ConfirmAction } from '@/components/confirm-action';
import { Deadline } from '@/components/deadline';
import { ButtonLink } from '@/components/ui/button';
import { WalletGate } from '@/components/wallet-gate';
import type { DealStatus, PublicDealView, Session } from '@/lib/api-schemas';
import type { ChainDeal } from '@/lib/deal-chain';
import { STATUS_LABEL } from '@/lib/deal-status';
import { cancelUnshipped, refundDeal, releaseDeal, sellerProceeds } from '@/lib/escrow';
import type { DealDeadlines } from '@/lib/escrow-state';
import { shortAddress } from '@/lib/format';
import { useSession } from '@/lib/session';

import { Facts, PanelText } from './panel';
import { PayPanel } from './pay-panel';
import { ShipForm } from './ship-form';

interface DealActionsProps {
  view: PublicDealView;
  status: DealStatus;
  /** The escrow's record, once the deal is funded. */
  chain: ChainDeal | null;
  deadlines: DealDeadlines;
  chainNow: number | null;
}

/** Statuses in which the seller or the buyer can act; the rest only need explaining. */
const ACTIONABLE: ReadonlySet<DealStatus> = new Set([
  'awaiting_payment',
  'funded',
  'shipped',
  'delivered',
]);

/** What the viewer can do next, or how the deal ended. */
export function DealActions(props: DealActionsProps) {
  return (
    <section
      aria-label="Langkah berikutnya"
      className="rounded-card border border-line bg-card p-5 shadow-card sm:p-6"
    >
      {ACTIONABLE.has(props.status) ? (
        <WalletGate
          plain
          purpose={props.status === 'awaiting_payment' ? 'membayar' : 'mengurus transaksi ini'}
        >
          {(session) => <PartyActions session={session} {...props} />}
        </WalletGate>
      ) : (
        <Outcome {...props} />
      )}
    </section>
  );
}

function PartyActions({
  session,
  view,
  status,
  chain,
  deadlines,
  chainNow,
}: DealActionsProps & { session: Session }) {
  const wagmiConfig = useConfig();
  const queryClient = useQueryClient();
  const me = session.user.walletAddress;
  const isSeller = me === view.sellerAddress;
  const isBuyer = chain !== null && chain.buyer.toLowerCase() === me;
  const refresh = () => queryClient.invalidateQueries();

  if (status === 'awaiting_payment') {
    if (!isSeller) return <PayPanel view={view} account={me} chainNow={chainNow} />;
    return (
      <div className="flex flex-col gap-4">
        <PanelText title="Menunggu pembayaran">
          Bagikan tautannya ke pembeli. Begitu dibayar, halaman ini berubah dan kamu bisa mengisi
          resi.
        </PanelText>
        <Facts
          items={[
            {
              label: 'Berlaku sampai',
              value: <Deadline at={Date.parse(view.offerExpiresAt) / 1000} now={chainNow} />,
            },
          ]}
        />
        <ButtonLink
          href={`/d/${view.publicCode}/bagikan`}
          variant="secondary"
          size="lg"
          className="w-full"
        >
          Bagikan tautan
        </ButtonLink>
      </div>
    );
  }

  if (chain === null || (!isSeller && !isBuyer)) {
    return (
      <PanelText title={STATUS_LABEL[status]}>
        Transaksi ini antara penjual dan pembelinya. Kamu masuk dengan wallet{' '}
        <span className="font-mono text-ink">{shortAddress(me)}</span>.
      </PanelText>
    );
  }

  const dealId = view.onchainDealId;
  const proceeds = sellerProceeds(chain.amount, chain.feeBps);
  const shipment =
    view.shipment === null
      ? []
      : [
          {
            label: 'Resi',
            value: (
              <span className="font-mono">
                {courierName(view.shipment.courierCode)} · {view.shipment.trackingNumber}
              </span>
            ),
          },
        ];
  const refund = (
    <ConfirmAction
      opener="link"
      variant="danger"
      label="Kembalikan dana ke pembeli"
      title="Kembalikan dana ke pembeli?"
      body={
        <>
          Pembeli menerima {formatRupiah(chain.amount)} utuh, tanpa biaya. Transaksi ditutup dan
          tidak bisa dibuka lagi.
        </>
      }
      confirmLabel="Ya, kembalikan"
      pendingLabel="Konfirmasi di wallet"
      onConfirm={async () => {
        await refundDeal(wagmiConfig, me, dealId);
        await refresh();
      }}
    />
  );

  if (status === 'funded') {
    const late = deadlines.ship !== undefined && chainNow !== null && chainNow >= deadlines.ship;
    const shipDeadline =
      deadlines.ship === undefined
        ? []
        : [{ label: 'Batas kirim', value: <Deadline at={deadlines.ship} now={chainNow} /> }];

    if (isBuyer) {
      return (
        <div className="flex flex-col gap-4">
          <PanelText title={late ? 'Penjual belum mengirim' : 'Dana kamu aman di escrow'}>
            {late
              ? 'Batas kirim sudah lewat. Kamu bisa membatalkan transaksi dan uangmu kembali utuh.'
              : 'Menunggu penjual mengirim paket. Begitu dikirim, nomor resinya muncul di sini.'}
          </PanelText>
          <Facts items={shipDeadline} />
          {late ? (
            <ConfirmAction
              variant="danger"
              label="Batalkan transaksi"
              title="Batalkan transaksi?"
              body={<>{formatRupiah(chain.amount)} kembali ke saldomu di escrow, tanpa biaya.</>}
              confirmLabel="Ya, batalkan"
              pendingLabel="Konfirmasi di wallet"
              onConfirm={async () => {
                await cancelUnshipped(wagmiConfig, me, dealId);
                await refresh();
              }}
            />
          ) : null}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <PanelText title={late ? 'Batas kirim sudah lewat' : 'Pembayaran masuk, kirim paketnya'}>
          {late
            ? 'Pembeli sekarang bisa membatalkan transaksi. Kalau barangnya tidak jadi dikirim, kembalikan dananya.'
            : `${formatRupiah(chain.amount)} terkunci di escrow. Kirim paketnya, lalu isi kurir dan nomor resi sebelum batas kirim.`}
        </PanelText>
        <Facts items={shipDeadline} />
        {late ? null : (
          <ShipForm
            session={session}
            view={view}
            account={me}
            ready={view.status === 'funded'}
            onShipped={refresh}
          />
        )}
        {refund}
      </div>
    );
  }

  // Shipped or delivered.
  const delivered = status === 'delivered';
  const clock =
    delivered && deadlines.inspection !== undefined
      ? [
          {
            label: 'Waktu cek barang',
            value: <Deadline at={deadlines.inspection} now={chainNow} />,
          },
        ]
      : !delivered && deadlines.delivery !== undefined
        ? [{ label: 'Batas sampai', value: <Deadline at={deadlines.delivery} now={chainNow} /> }]
        : [];

  if (isBuyer) {
    return (
      <div className="flex flex-col gap-4">
        <PanelText title={delivered ? 'Paket sudah sampai' : 'Paket dalam perjalanan'}>
          {delivered
            ? 'Cek barangnya. Kalau sesuai, teruskan dananya ke penjual. Tanpa keluhan, dana cair sendiri saat waktu cek habis.'
            : 'Setelah paket kamu terima dan isinya sesuai deskripsi, teruskan dananya ke penjual.'}
        </PanelText>
        <Facts items={[...shipment, ...clock]} />
        <ConfirmAction
          variant="accent"
          label="Barang sesuai"
          title="Teruskan dana ke penjual?"
          body={
            <>
              Penjual menerima {formatRupiah(proceeds)} setelah biaya. Ini tidak bisa dibatalkan,
              jadi pastikan barangnya sudah kamu terima.
            </>
          }
          confirmLabel="Ya, barang sesuai"
          pendingLabel="Konfirmasi di wallet"
          onConfirm={async () => {
            await releaseDeal(wagmiConfig, me, dealId);
            await refresh();
          }}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <PanelText title={delivered ? 'Paket sudah sampai' : 'Paket dikirim'}>
        {delivered
          ? 'Pembeli sedang mengecek barang. Tanpa keluhan, dana cair otomatis saat waktu cek habis.'
          : `${formatRupiah(proceeds)} cair ke saldomu setelah pembeli mengonfirmasi, atau otomatis saat waktu cek barang habis.`}
      </PanelText>
      <Facts items={[...shipment, ...clock]} />
      {refund}
    </div>
  );
}

/** How a deal that needs no action stands, with the next step for its parties. */
function Outcome({ view, status, chain }: DealActionsProps) {
  const { activeSession } = useSession();
  const me = activeSession?.user.walletAddress;
  const isSeller = me !== undefined && me === view.sellerAddress;
  const isBuyer = me !== undefined && chain !== null && chain.buyer.toLowerCase() === me;
  const withdraw = (
    <ButtonLink href="/saldo" size="lg" className="mt-4 w-full">
      Tarik saldo
    </ButtonLink>
  );

  switch (status) {
    case 'released':
      if (isSeller && chain !== null) {
        return (
          <>
            <PanelText title="Dana sudah cair">
              {formatRupiah(sellerProceeds(chain.amount, chain.feeBps))} masuk ke saldomu di escrow.
              Tarik ke wallet kapan saja.
            </PanelText>
            {withdraw}
          </>
        );
      }
      return <PanelText title="Transaksi selesai">Dana sudah diteruskan ke penjual.</PanelText>;
    case 'refunded':
      if (isBuyer) {
        return (
          <>
            <PanelText title="Dana dikembalikan">
              {formatRupiah(chain.amount)} masuk ke saldomu di escrow. Tarik ke wallet kapan saja.
            </PanelText>
            {withdraw}
          </>
        );
      }
      return (
        <PanelText title="Dana dikembalikan ke pembeli">Transaksi ditutup tanpa biaya.</PanelText>
      );
    case 'expired':
      return (
        <>
          <PanelText title="Penawaran kedaluwarsa">
            {isSeller
              ? 'Tidak ada yang membayar sampai batas waktunya. Buat tautan baru untuk menawarkan lagi.'
              : 'Penawaran ini sudah tidak bisa dibayar. Minta penjual membuat tautan baru.'}
          </PanelText>
          {isSeller ? (
            <ButtonLink href="/jual" variant="secondary" size="lg" className="mt-4 w-full">
              Buat tautan baru
            </ButtonLink>
          ) : null}
        </>
      );
    case 'cancelled':
      return (
        <PanelText title="Tautan dibatalkan">
          Penjual menarik penawaran ini sebelum dibayar.
        </PanelText>
      );
    case 'disputed':
    case 'ruled':
    case 'panel_review':
      return (
        <PanelText title="Dalam sengketa">
          Dana tetap terkunci di escrow sampai sengketanya diputus. Halaman sengketa belum tersedia
          di versi ini.
        </PanelText>
      );
    case 'resolved':
      return (
        <PanelText title="Sengketa selesai">
          Dana sudah dibagi sesuai putusan. Bagian masing-masing ada di halaman Saldo.
        </PanelText>
      );
    default:
      return <PanelText title={STATUS_LABEL[status]} />;
  }
}
