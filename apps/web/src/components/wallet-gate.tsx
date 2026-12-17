'use client';

import { Wallet } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useConnect, useConnection, useConnectors, useSwitchChain } from 'wagmi';

import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import type { Session } from '@/lib/api-schemas';
import { errorMessage } from '@/lib/errors';
import { shortAddress } from '@/lib/format';
import { useSession } from '@/lib/session';
import { targetChain } from '@/lib/wagmi';

interface WalletGateProps {
  /** What signing in is for, e.g. "membuat tautan". */
  purpose: string;
  /** Rendered once a wallet is connected on the right chain and signed in. */
  children: (session: Session) => ReactNode;
  /** Without its own card, for a place that already is one. */
  plain?: boolean;
}

/** The one step still missing before an action: connect, switch network, or sign in. */
export function WalletGate({ purpose, children, plain = false }: WalletGateProps) {
  const { address, status, chainId } = useConnection();
  const { activeSession, loading } = useSession();

  if (status === 'reconnecting' || loading) {
    return (
      <div
        aria-hidden
        className={
          plain ? 'h-32 rounded-control bg-raised' : 'h-40 rounded-card border border-line bg-card'
        }
      />
    );
  }
  if (status === 'connected' && chainId === targetChain.id && activeSession !== null) {
    return children(activeSession);
  }
  return (
    <section
      className={
        plain
          ? undefined
          : 'max-w-lg rounded-card border border-line bg-card p-5 shadow-card sm:p-6'
      }
    >
      {plain ? null : (
        <div className="mb-4 flex size-10 items-center justify-center rounded-control bg-raised">
          <Wallet aria-hidden className="size-[18px] text-ink-soft" strokeWidth={1.5} />
        </div>
      )}
      <h2 className="text-lg font-medium text-ink">Masuk dengan wallet</h2>
      <p className="mt-1 text-sm text-ink-soft">
        Untuk {purpose}, hubungkan wallet lalu tanda tangani pesan masuk. Tidak ada biaya gas untuk
        masuk.
      </p>
      <div className="mt-5">
        {status !== 'connected' ? (
          <ConnectStep />
        ) : chainId !== targetChain.id ? (
          <SwitchStep />
        ) : (
          <SignInStep address={address} />
        )}
      </div>
    </section>
  );
}

function ConnectStep() {
  const connectors = useConnectors();
  const { mutate: connect, isPending, variables, error } = useConnect();
  return (
    <div className="flex flex-col gap-2">
      {connectors.map((connector) => (
        <Button
          key={connector.uid}
          variant={connector.type === 'mock' ? 'primary' : 'secondary'}
          className="justify-start"
          pending={isPending && variables.connector === connector}
          onClick={() => {
            connect({ connector, chainId: targetChain.id });
          }}
        >
          {connector.type === 'mock'
            ? 'Wallet uji (Anvil)'
            : connector.id === 'injected'
              ? 'Wallet browser'
              : connector.name}
        </Button>
      ))}
      {error ? <Notice tone="bad">{errorMessage(error)}</Notice> : null}
    </div>
  );
}

function SwitchStep() {
  const { mutate: switchChain, isPending, error } = useSwitchChain();
  return (
    <div className="flex flex-col gap-2">
      <Notice>Wallet kamu tersambung ke jaringan lain.</Notice>
      <Button
        pending={isPending}
        onClick={() => {
          switchChain({ chainId: targetChain.id });
        }}
      >
        Ganti ke {targetChain.name}
      </Button>
      {error ? <Notice tone="bad">{errorMessage(error)}</Notice> : null}
    </div>
  );
}

function SignInStep({ address }: { address: string }) {
  const { signIn, signingIn } = useSession();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-ink-mute">
        Wallet tersambung: <span className="font-mono text-ink">{shortAddress(address)}</span>
      </p>
      <Button
        pending={signingIn}
        onClick={() => {
          setError(null);
          signIn().catch((cause: unknown) => {
            setError(errorMessage(cause));
          });
        }}
      >
        {signingIn ? 'Tanda tangani di wallet' : 'Masuk'}
      </Button>
      {error === null ? null : <Notice tone="bad">{error}</Notice>}
    </div>
  );
}
