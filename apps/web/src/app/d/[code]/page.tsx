import type { Metadata } from 'next';
import { Suspense } from 'react';

import { DealScreen, DealScreenSkeleton } from './deal-screen';

export const metadata: Metadata = { title: 'Transaksi' };

export default function DealPage({ params }: PageProps<'/d/[code]'>) {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 md:py-10">
      <Suspense fallback={<DealScreenSkeleton />}>
        {params.then(({ code }) => (
          <DealScreen code={code} />
        ))}
      </Suspense>
    </div>
  );
}
