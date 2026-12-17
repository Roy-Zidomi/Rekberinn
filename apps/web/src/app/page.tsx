import { ArrowRight } from 'lucide-react';

import { DealReceipt } from '@/components/deal-receipt';
import { ButtonLink, buttonClass } from '@/components/ui/button';
import { routeSteps } from '@/lib/deal-status';

/** What the product promises, shown as the card a buyer actually sees. */
function PreviewReceipt() {
  return (
    <DealReceipt
      category="Gadget"
      code="K7Q2M9XD"
      status={{ tone: 'live', label: 'Dikirim' }}
      title="iPhone 13 128GB, baterai 89%"
      amount={650_000_000n}
      steps={routeSteps('shipped', { funded: '12 Des\n10.42', shipped: '12 Des\n15.08' })}
      lines={[
        { label: 'Penjual', value: '0x8f3c…a21d', mono: true },
        { label: 'Kurir', value: 'JNE · CGK2104458812', mono: true },
        { label: 'Cek barang', value: '2 hari setelah sampai' },
        { label: 'Biaya', value: '1% dari penjual' },
      ]}
    />
  );
}

const STEPS = [
  {
    title: 'Penjual membuat tautan',
    body: 'Judul, foto, harga, dan jendela waktu ditandatangani wallet penjual, lalu tautannya dibagikan di chat.',
  },
  {
    title: 'Pembeli membayar ke escrow',
    body: 'Uang terkunci di smart contract. Penjual tahu dananya ada, tapi belum bisa menariknya.',
  },
  {
    title: 'Penjual mengirim paket',
    body: 'Nomor resi disimpan terenkripsi. Yang tercatat on-chain hanya sidik jarinya.',
  },
  {
    title: 'Barang sampai, dana cair',
    body: 'Pembeli menekan "Barang sesuai", atau dana cair sendiri saat waktu cek barang habis tanpa keluhan.',
  },
] as const;

export default function HomePage() {
  return (
    <>
      <section className="mx-auto grid w-full max-w-6xl items-center gap-12 px-4 pb-16 pt-12 sm:px-6 md:grid-cols-[1fr_minmax(0,420px)] md:gap-16 md:pb-24 md:pt-20">
        <div className="max-w-xl animate-rise">
          <h1 className="text-[40px] font-medium leading-[1.05] tracking-[-0.02em] text-ink sm:text-[56px] sm:tracking-[-0.03em]">
            Uang pembeli aman sampai paketnya diterima
          </h1>
          <p className="mt-5 max-w-[36rem] text-lg leading-7 text-ink-soft">
            Rekberin menahan pembayaran di smart contract dan meneruskannya ke penjual setelah
            barang sampai. Untuk jual beli barang bekas dengan orang yang belum kamu kenal.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <ButtonLink
              href="/jual"
              size="lg"
              icon={<ArrowRight aria-hidden className="order-last size-4" strokeWidth={1.75} />}
            >
              Buat tautan rekber
            </ButtonLink>
            <a href="#cara-kerja" className={buttonClass('ghost', 'lg')}>
              Cara kerjanya
            </a>
          </div>
          <p className="mt-6 font-mono text-xs text-ink-mute">
            Biaya 1% dari penjual · pembeli tidak membayar biaya
          </p>
        </div>
        <div className="relative animate-rise [animation-delay:60ms]">
          <PreviewReceipt />
        </div>
      </section>

      <section id="cara-kerja" className="border-t border-line bg-card">
        <div className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6 md:py-24">
          <h2 className="max-w-xl text-[28px] font-medium leading-tight text-ink sm:text-[32px]">
            Dari tautan sampai dana cair
          </h2>
          <p className="mt-3 max-w-xl text-ink-soft">
            Setiap langkah tercatat di blockchain, jadi tidak ada pihak yang bisa memindahkan
            uangnya diam-diam, termasuk kami.
          </p>
          <ol className="relative mt-12 grid gap-10 md:grid-cols-4 md:gap-6">
            <span
              aria-hidden
              className="absolute left-[7px] top-2 h-[calc(100%-16px)] border-l-2 border-dashed border-line-strong md:left-2 md:right-8 md:top-[7px] md:h-0 md:border-l-0 md:border-t-2"
            />
            {STEPS.map((step, index) => (
              <li key={step.title} className="relative pl-9 md:pl-0 md:pt-10">
                <span
                  aria-hidden
                  className={
                    index === STEPS.length - 1
                      ? 'absolute left-0 top-1 size-4 rounded-full border-[3px] border-ember bg-card md:top-0'
                      : 'absolute left-0 top-1 size-4 rounded-full bg-ink ring-4 ring-card md:top-0'
                  }
                />
                <p className="font-mono text-xs text-ink-mute">
                  {String(index + 1).padStart(2, '0')}
                </p>
                <h3 className="mt-1 text-body font-medium text-ink">{step.title}</h3>
                <p className="mt-2 text-sm text-ink-soft">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-16 sm:px-6 md:grid-cols-2 md:py-20">
        <div>
          <h2 className="text-[28px] font-medium leading-tight text-ink">Kalau ada masalah</h2>
          <p className="mt-3 text-ink-soft">
            Paket tidak datang atau barang tidak sesuai? Pembeli membuka sengketa selama waktu cek
            barang. Wasit membaca bukti dari kedua pihak dan memutus berapa bagian yang kembali ke
            pembeli. Putusannya bisa dibanding ke panel manusia.
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line">
          {[
            { label: 'Penjual tidak mengirim', value: 'Dana kembali utuh' },
            { label: 'Penjual mengembalikan', value: 'Tanpa biaya' },
            { label: 'Paket hilang di jalan', value: 'Diputus Wasit' },
            { label: 'Barang sesuai', value: 'Dana ke penjual' },
          ].map((item) => (
            <div key={item.label} className="bg-card p-4 sm:p-5">
              <dt className="text-caption text-ink-mute">{item.label}</dt>
              <dd className="mt-1 text-body font-medium text-ink">{item.value}</dd>
            </div>
          ))}
        </dl>
      </section>
    </>
  );
}
