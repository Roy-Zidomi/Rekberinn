import type { Metadata } from 'next';

import { CreateDealForm } from './create-deal-form';

export const metadata: Metadata = { title: 'Buat tautan' };

export default function CreateDealPage() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 md:py-12">
      <header className="max-w-2xl">
        <h1 className="text-[28px] font-medium leading-tight text-ink sm:text-[32px]">
          Buat tautan rekber
        </h1>
        <p className="mt-2 text-ink-soft">
          Isi detail barangmu, lalu bagikan tautannya di chat. Pembeli membayar ke escrow, dan
          uangnya cair ke kamu setelah barang sampai.
        </p>
      </header>
      <div className="mt-8">
        <CreateDealForm />
      </div>
    </div>
  );
}
