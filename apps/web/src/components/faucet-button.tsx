'use client';

import { formatRupiah } from '@rekberin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Address } from 'viem';
import { useConfig, useReadContract } from 'wagmi';

import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { config } from '@/lib/config';
import { cx } from '@/lib/cx';
import { errorMessage } from '@/lib/errors';
import { claimFaucet, midr } from '@/lib/escrow';
import { formatDateTime, fromUnix } from '@/lib/format';

/** Test mIDR from the MockIDR faucet, once a day per wallet. Shown in demo mode only. */
export function FaucetButton({
  account,
  chainNow,
  disabled = false,
  className,
}: {
  account: Address;
  chainNow: number | null;
  disabled?: boolean;
  className?: string;
}) {
  const wagmiConfig = useConfig();
  const queryClient = useQueryClient();
  const enabled = { enabled: config.demoMode };
  const amount = useReadContract({ ...midr, functionName: 'FAUCET_AMOUNT', query: enabled });
  const cooldown = useReadContract({ ...midr, functionName: 'FAUCET_COOLDOWN', query: enabled });
  const last = useReadContract({
    ...midr,
    functionName: 'lastFaucetAt',
    args: [account],
    query: enabled,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!config.demoMode) return null;

  const readyAt =
    last.data !== undefined && cooldown.data !== undefined && last.data > 0n
      ? Number(last.data + cooldown.data)
      : 0;
  const ready = chainNow === null || chainNow >= readyAt;

  async function claim() {
    setPending(true);
    setError(null);
    try {
      await claimFaucet(wagmiConfig, account);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
      await queryClient.invalidateQueries();
    }
  }

  return (
    <div className={cx('flex flex-col gap-2', className)}>
      <Button
        variant="secondary"
        pending={pending}
        disabled={disabled || !ready}
        onClick={() => {
          void claim();
        }}
      >
        {ready
          ? `Ambil ${amount.data === undefined ? 'mIDR uji' : formatRupiah(amount.data)} dari faucet`
          : `Faucet bisa dipakai lagi ${formatDateTime(fromUnix(readyAt))}`}
      </Button>
      {error === null ? null : <Notice tone="bad">{error}</Notice>}
    </div>
  );
}
