'use client';

import { ChevronDown, LogOut, Wallet } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';
import type { Connector } from 'wagmi';
import { useConnect, useConnection, useConnectors, useDisconnect, useSwitchChain } from 'wagmi';

import { Button } from '@/components/ui/button';
import { useDismiss } from '@/components/ui/use-dismiss';
import { errorMessage } from '@/lib/errors';
import { displayAddress, shortAddress } from '@/lib/format';
import { useSession } from '@/lib/session';
import { targetChain } from '@/lib/wagmi';

const PANEL =
  'absolute right-0 top-[calc(100%+8px)] z-30 w-72 origin-top-right animate-rise rounded-card border border-line bg-card p-2 shadow-float';

function connectorLabel(connector: Connector): string {
  if (connector.type === 'mock') return 'Wallet uji (Anvil)';
  if (connector.id === 'injected') return 'Wallet browser';
  return connector.name;
}

/** Connects a wallet, signs in with it (SIWE), and offers the account menu. */
export function WalletControl() {
  const { address, status, chainId } = useConnection();
  const connectors = useConnectors();
  const { mutate: connect, isPending: connecting, error: connectError } = useConnect();
  const { mutate: disconnect } = useDisconnect();
  const { mutate: switchChain, isPending: switching } = useSwitchChain();
  const { activeSession, signIn, signingIn, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
  }, []);
  useDismiss(ref, open, close);

  if (status === 'reconnecting') {
    return <div aria-hidden className="h-8 w-36 rounded-control bg-raised" />;
  }

  if (status !== 'connected') {
    return (
      <div ref={ref} className="relative">
        <Button
          size="sm"
          variant="primary"
          pending={connecting}
          icon={<Wallet aria-hidden className="size-4" strokeWidth={1.75} />}
          onClick={() => {
            setOpen((value) => !value);
          }}
          aria-expanded={open}
        >
          Hubungkan wallet
        </Button>
        {open ? (
          <div className={PANEL} role="menu" aria-label="Pilih wallet">
            <p className="px-2 pb-2 pt-1 text-caption text-ink-mute">Pilih wallet</p>
            {connectors.map((connector) => (
              <button
                key={connector.uid}
                type="button"
                role="menuitem"
                className="flex h-10 w-full items-center gap-2.5 rounded-control px-2 text-left text-sm text-ink transition-colors duration-150 ease-out hover:bg-raised"
                onClick={() => {
                  connect({ connector, chainId: targetChain.id });
                  setOpen(false);
                }}
              >
                {connector.icon ? (
                  // Wallet icons are data URLs announced by the extension (EIP-6963).
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={connector.icon} alt="" className="size-5 rounded-[5px]" />
                ) : (
                  <Wallet aria-hidden className="size-5 text-ink-mute" strokeWidth={1.5} />
                )}
                {connectorLabel(connector)}
              </button>
            ))}
            <p className="px-2 pb-1 pt-2 text-caption text-ink-mute">
              Belum punya wallet? Pasang MetaMask atau Rabby, lalu muat ulang halaman ini.
            </p>
          </div>
        ) : null}
        {connectError && !open ? (
          <p
            role="alert"
            className="absolute right-0 top-[calc(100%+8px)] w-64 rounded-control border border-bad/15 bg-bad-wash px-3 py-2 text-caption text-bad"
          >
            {errorMessage(connectError)}
          </p>
        ) : null}
      </div>
    );
  }

  if (chainId !== targetChain.id) {
    return (
      <Button
        size="sm"
        variant="secondary"
        pending={switching}
        onClick={() => {
          switchChain({ chainId: targetChain.id });
        }}
      >
        Ganti ke {targetChain.name}
      </Button>
    );
  }

  if (activeSession === null) {
    return (
      <div className="relative flex items-center gap-2">
        <span className="hidden font-mono text-caption text-ink-soft sm:inline">
          {shortAddress(address)}
        </span>
        <Button
          size="sm"
          variant="primary"
          pending={signingIn}
          onClick={() => {
            setSignInError(null);
            signIn().catch((error: unknown) => {
              setSignInError(errorMessage(error));
            });
          }}
        >
          {signingIn ? 'Tanda tangani di wallet' : 'Masuk'}
        </Button>
        {signInError === null ? null : (
          <p
            role="alert"
            className="absolute right-0 top-[calc(100%+8px)] z-30 w-64 rounded-control border border-bad/15 bg-bad-wash px-3 py-2 text-caption text-bad"
          >
            {signInError}
          </p>
        )}
      </div>
    );
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((value) => !value);
        }}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex h-8 items-center gap-2 rounded-control border border-line-strong bg-card pl-2.5 pr-2 text-caption text-ink transition-colors duration-150 ease-out hover:bg-raised"
      >
        <span aria-hidden className="size-1.5 rounded-full bg-ok" />
        <span className="font-mono">{shortAddress(address)}</span>
        <ChevronDown aria-hidden className="size-4 text-ink-mute" strokeWidth={1.5} />
      </button>
      {open ? (
        <div className={PANEL} role="menu" aria-label="Akun">
          <div className="px-2 pb-2 pt-1">
            <p className="text-caption text-ink-mute">Masuk sebagai</p>
            <p className="break-all font-mono text-caption text-ink">{displayAddress(address)}</p>
          </div>
          <div className="my-1 h-px bg-line" />
          {[
            { href: '/transaksi', label: 'Transaksi saya' },
            { href: '/saldo', label: 'Saldo' },
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              role="menuitem"
              onClick={close}
              className="flex h-9 items-center rounded-control px-2 text-sm text-ink transition-colors duration-150 ease-out hover:bg-raised"
            >
              {item.label}
            </Link>
          ))}
          <button
            type="button"
            role="menuitem"
            className="flex h-9 w-full items-center gap-2 rounded-control px-2 text-left text-sm text-ink-soft transition-colors duration-150 ease-out hover:bg-raised hover:text-ink"
            onClick={() => {
              close();
              void signOut().finally(() => {
                disconnect();
              });
            }}
          >
            <LogOut aria-hidden className="size-4" strokeWidth={1.5} />
            Keluar
          </button>
        </div>
      ) : null}
    </div>
  );
}
