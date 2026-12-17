import type { Metadata } from 'next';

import { MyDeals } from './my-deals';

export const metadata: Metadata = { title: 'Transaksi saya' };

export default function MyDealsPage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 md:py-12">
      <h1 className="text-[28px] font-medium leading-tight text-ink sm:text-[32px]">
        Transaksi saya
      </h1>
      <p className="mt-2 text-ink-soft">Tautan yang kamu buat dan transaksi yang kamu bayar.</p>
      <div className="mt-8">
        <MyDeals />
      </div>
    </div>
  );
}
