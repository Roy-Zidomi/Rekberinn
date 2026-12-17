import type { Metadata } from 'next';

import { Balances } from './balances';

export const metadata: Metadata = { title: 'Saldo' };

export default function BalancePage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 md:py-12">
      <h1 className="text-[28px] font-medium leading-tight text-ink sm:text-[32px]">Saldo</h1>
      <p className="mt-2 max-w-2xl text-ink-soft">
        Dana dari transaksi yang selesai atau dikembalikan menunggu di smart contract escrow, dan
        hanya wallet kamu yang bisa menariknya.
      </p>
      <div className="mt-8">
        <Balances />
      </div>
    </div>
  );
}
