'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { WagmiProvider } from 'wagmi';

import { SessionProvider } from '@/lib/session';
import { createWagmiConfig } from '@/lib/wagmi';

/** Wallet, data cache and session for the whole app. */
export function Providers({ children }: { children: ReactNode }) {
  // One config and one cache per browser tab; a fresh pair for every server render.
  const [wagmiConfig] = useState(createWagmiConfig);
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 10_000, retry: 1, refetchOnWindowFocus: true },
        },
      }),
  );

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <SessionProvider>{children}</SessionProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
