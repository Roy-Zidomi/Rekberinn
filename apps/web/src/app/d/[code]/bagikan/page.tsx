import type { Metadata } from 'next';
import { Suspense } from 'react';

import { ShareDeal, ShareDealSkeleton } from './share-deal';

export const metadata: Metadata = { title: 'Bagikan tautan' };

export default function ShareDealPage({ params }: PageProps<'/d/[code]/bagikan'>) {
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-8 sm:px-6 md:py-12">
      <Suspense fallback={<ShareDealSkeleton />}>
        {params.then(({ code }) => (
          <ShareDeal code={code} />
        ))}
      </Suspense>
    </div>
  );
}
