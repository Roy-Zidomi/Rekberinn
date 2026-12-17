import { useQuery } from '@tanstack/react-query';

import { api } from './api';

/** Query keys of the API's deal views; signing in or out invalidates everything under `deal`. */
export const dealKeys = {
  all: ['deal'] as const,
  public: (code: string) => ['deal', 'public', code] as const,
};

/** The deal behind a shared link, refreshed while the page is open. */
export function usePublicDeal(code: string, refetchInterval: number | false = false) {
  return useQuery({
    queryKey: dealKeys.public(code),
    queryFn: () => api.publicDeal(code),
    refetchInterval,
  });
}
