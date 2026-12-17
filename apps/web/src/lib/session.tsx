'use client';

/**
 * Sign-in with the wallet (SIWE, EIP-4361). The API keeps the session in an httpOnly cookie; this
 * context holds what `GET /auth/session` returns, including the CSRF token for writes.
 */
import { signMessage } from '@wagmi/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useMemo, type ReactNode } from 'react';
import type { Address } from 'viem';
import { createSiweMessage } from 'viem/siwe';
import { useConfig, useConnection } from 'wagmi';

import { api } from './api';
import type { Session } from './api-schemas';
import { config } from './config';

export const SESSION_QUERY_KEY = ['session'] as const;

/** The statement the API expects in the sign-in message (apps/api/src/testing/siwe.ts). */
const SIWE_STATEMENT = 'Masuk ke Rekberin';

interface SessionContextValue {
  /** Whoever is signed in, whatever wallet is connected now. */
  session: Session | null;
  /** True while the session is first loaded. */
  loading: boolean;
  /** The session, if it belongs to the connected wallet: actions need both to agree. */
  activeSession: Session | null;
  signIn: () => Promise<Session>;
  signingIn: boolean;
  signInError: unknown;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const value = use(SessionContext);
  if (value === null) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

function sameAddress(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  return a.toLowerCase() === b.toLowerCase();
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const wagmiConfig = useConfig();
  const { address } = useConnection();

  const sessionQuery = useQuery({
    queryKey: SESSION_QUERY_KEY,
    queryFn: () => api.session(),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const signInMutation = useMutation({
    mutationFn: async (wallet: Address) => {
      const { nonce } = await api.nonce(wallet);
      const message = createSiweMessage({
        address: wallet,
        chainId: config.chainId,
        domain: window.location.host,
        uri: window.location.origin,
        nonce,
        version: '1',
        statement: SIWE_STATEMENT,
        issuedAt: new Date(),
      });
      const signature = await signMessage(wagmiConfig, { account: wallet, message });
      return api.verify(message, signature);
    },
    onSuccess: (session) => {
      queryClient.setQueryData(SESSION_QUERY_KEY, session);
      // Views of deals depend on who is asking.
      void queryClient.invalidateQueries({ queryKey: ['deal'] });
      void queryClient.invalidateQueries({ queryKey: ['my-deals'] });
    },
  });

  const signOutMutation = useMutation({
    mutationFn: async (session: Session) => {
      await api.logout(session.csrfToken);
    },
    onSettled: () => {
      queryClient.setQueryData(SESSION_QUERY_KEY, null);
      queryClient.removeQueries({ queryKey: ['my-deals'] });
      void queryClient.invalidateQueries({ queryKey: ['deal'] });
    },
  });

  const session = sessionQuery.data ?? null;
  const { mutateAsync: signInAsync, isPending: signingIn, error: signInError } = signInMutation;
  const { mutateAsync: signOutAsync } = signOutMutation;

  const value = useMemo<SessionContextValue>(
    () => ({
      session,
      loading: sessionQuery.isPending,
      activeSession:
        session !== null && sameAddress(session.user.walletAddress, address) ? session : null,
      signIn: () => {
        if (address === undefined) return Promise.reject(new Error('No wallet is connected'));
        return signInAsync(address);
      },
      signingIn,
      signInError,
      signOut: async () => {
        if (session !== null) await signOutAsync(session);
      },
    }),
    [session, sessionQuery.isPending, address, signInAsync, signingIn, signInError, signOutAsync],
  );

  return <SessionContext value={value}>{children}</SessionContext>;
}
