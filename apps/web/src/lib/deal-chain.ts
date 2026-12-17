import type { Hex } from 'viem';
import { useReadContract } from 'wagmi';

import { escrow } from './escrow';

/** The deal as the escrow holds it, refreshed every two seconds. */
export function useChainDeal(dealId: Hex) {
  return useReadContract({
    ...escrow,
    functionName: 'getDeal',
    args: [dealId],
    query: { refetchInterval: 2_000 },
  });
}

export type ChainDeal = NonNullable<ReturnType<typeof useChainDeal>['data']>;
