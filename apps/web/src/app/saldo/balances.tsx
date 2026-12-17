'use client';

import { formatRupiah } from '@rekberin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Address } from 'viem';
import { useConfig, useReadContract } from 'wagmi';

import { FaucetButton } from '@/components/faucet-button';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { WalletGate } from '@/components/wallet-gate';
import { useChainNow } from '@/lib/chain-clock';
import { config } from '@/lib/config';
import { errorMessage } from '@/lib/errors';
import { escrow, midr, withdrawMidr } from '@/lib/escrow';
import { shortAddress } from '@/lib/format';

export function Balances() {
  return (
    <WalletGate purpose="melihat dan menarik saldo">
      {(session) => <BalanceCards account={session.user.walletAddress} />}
    </WalletGate>
  );
}

function BalanceCards({ account }: { account: Address }) {
  const wagmiConfig = useConfig();
  const queryClient = useQueryClient();
  const chainNow = useChainNow();
  const claimable = useReadContract({
    ...escrow,
    functionName: 'claimable',
    args: [config.midrAddress, account],
    query: { refetchInterval: 4_000 },
  });
  const wallet = useReadContract({
    ...midr,
    functionName: 'balanceOf',
    args: [account],
    query: { refetchInterval: 4_000 },
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [withdrawn, setWithdrawn] = useState<bigint | null>(null);

  const available = claimable.data;

  async function withdraw() {
    if (available === undefined || available === 0n) return;
    setPending(true);
    setError(null);
    setWithdrawn(null);
    try {
      await withdrawMidr(wagmiConfig, account);
      setWithdrawn(available);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
      await queryClient.invalidateQueries();
    }
  }

  return (
    <div className="grid items-start gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section
        aria-labelledby="claimable-title"
        className="flex flex-col rounded-card border border-line bg-card p-5 shadow-card sm:p-6"
      >
        <h2 id="claimable-title" className="text-sm text-ink-mute">
          Bisa ditarik
        </h2>
        <p
          aria-live="polite"
          className="mt-2 text-[40px] font-medium leading-none tabular-nums text-ink"
        >
          {available === undefined ? '–' : formatRupiah(available)}
        </p>
        <p className="mt-3 text-caption text-ink-mute">
          Tersimpan di escrow{' '}
          <span className="font-mono">{shortAddress(config.escrowAddress)}</span>. Ditarik utuh
          dalam satu transaksi, tanpa biaya dari Rekberin.
        </p>
        <Button
          size="lg"
          className="mt-6 w-full sm:w-auto sm:self-start"
          pending={pending}
          disabled={available === undefined || available === 0n}
          onClick={() => {
            void withdraw();
          }}
        >
          {pending ? 'Konfirmasi di wallet' : 'Tarik ke wallet'}
        </Button>
        {withdrawn === null ? null : (
          <Notice tone="ok" className="mt-3">
            {formatRupiah(withdrawn)} sudah masuk ke wallet kamu.
          </Notice>
        )}
        {error === null ? null : (
          <Notice tone="bad" className="mt-3">
            {error}
          </Notice>
        )}
      </section>

      <section
        aria-labelledby="wallet-title"
        className="flex flex-col rounded-card border border-line bg-card p-5 sm:p-6"
      >
        <h2 id="wallet-title" className="text-sm text-ink-mute">
          Di wallet kamu
        </h2>
        <p className="mt-2 text-2xl font-medium tabular-nums text-ink">
          {wallet.data === undefined ? '–' : formatRupiah(wallet.data)}
        </p>
        <p className="mt-3 text-caption text-ink-mute">
          mIDR di <span className="font-mono">{shortAddress(account)}</span>. Token uji tanpa nilai
          untuk membayar rekber.
        </p>
        <FaucetButton account={account} chainNow={chainNow} className="mt-6" />
      </section>
    </div>
  );
}
