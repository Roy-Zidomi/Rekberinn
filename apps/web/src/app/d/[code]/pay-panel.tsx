'use client';

import { formatRupiah, offerTypedDataJsonSchema } from '@rekberin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Address } from 'viem';
import { useBalance, useConfig, useReadContract } from 'wagmi';

import { Deadline } from '@/components/deadline';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import type { PublicDealView } from '@/lib/api-schemas';
import { config } from '@/lib/config';
import { errorMessage } from '@/lib/errors';
import { approveMidr, claimFaucet, escrow, fundDeal, midr } from '@/lib/escrow';
import { formatBps, formatDateTime, fromUnix, shortAddress } from '@/lib/format';
import { targetChain } from '@/lib/wagmi';

import { Facts, PanelText, Step } from './panel';

type Stage = 'idle' | 'faucet' | 'approve' | 'fund';

/** The buyer pays the signed offer: test mIDR from the faucet if needed, approve, then fund. */
export function PayPanel({
  view,
  account,
  chainNow,
}: {
  view: PublicDealView;
  account: Address;
  chainNow: number | null;
}) {
  const wagmiConfig = useConfig();
  const queryClient = useQueryClient();
  const amount = BigInt(view.amount);
  const expiry = Date.parse(view.offerExpiresAt) / 1000;

  const balance = useReadContract({
    ...midr,
    functionName: 'balanceOf',
    args: [account],
    query: { refetchInterval: 4_000 },
  });
  const allowance = useReadContract({
    ...midr,
    functionName: 'allowance',
    args: [account, config.escrowAddress],
  });
  const fee = useReadContract({ ...escrow, functionName: 'feeBps' });
  const faucetAmount = useReadContract({
    ...midr,
    functionName: 'FAUCET_AMOUNT',
    query: { enabled: config.demoMode },
  });
  const faucetCooldown = useReadContract({
    ...midr,
    functionName: 'FAUCET_COOLDOWN',
    query: { enabled: config.demoMode },
  });
  const lastFaucet = useReadContract({
    ...midr,
    functionName: 'lastFaucetAt',
    args: [account],
    query: { enabled: config.demoMode },
  });
  const gas = useBalance({ address: account });

  const [stage, setStage] = useState<Stage>('idle');
  const [error, setError] = useState<string | null>(null);

  const offer = view.offer;
  if (offer === null) {
    return (
      <PanelText title="Belum bisa dibayar">
        Penawaran ini belum siap dibayar. Coba muat ulang halaman sebentar lagi.
      </PanelText>
    );
  }
  if (view.offerBuyerAddress !== null && view.offerBuyerAddress !== account) {
    return (
      <PanelText title="Tautan khusus pembeli tertentu">
        Penawaran ini hanya bisa dibayar wallet{' '}
        <span className="font-mono text-ink">{shortAddress(view.offerBuyerAddress)}</span>. Kamu
        masuk dengan <span className="font-mono text-ink">{shortAddress(account)}</span>.
      </PanelText>
    );
  }

  const enough = balance.data !== undefined && balance.data >= amount;
  const approved = allowance.data !== undefined && allowance.data >= amount;
  const faucetAt =
    lastFaucet.data !== undefined && faucetCooldown.data !== undefined && lastFaucet.data > 0n
      ? Number(lastFaucet.data + faucetCooldown.data)
      : 0;
  const faucetReady = chainNow === null || chainNow >= faucetAt;
  const busy = stage !== 'idle';

  async function run(next: Stage, work: () => Promise<unknown>) {
    setError(null);
    setStage(next);
    try {
      await work();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setStage('idle');
      await queryClient.invalidateQueries();
    }
  }

  function pay() {
    if (offer === null) return;
    void run(approved ? 'fund' : 'approve', async () => {
      if (!approved) await approveMidr(wagmiConfig, account, amount);
      setStage('fund');
      const { message } = offerTypedDataJsonSchema.parse(offer.typedData);
      await fundDeal(wagmiConfig, account, message, offer.signature);
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <PanelText title="Bayar ke escrow">
        Uangmu ditahan smart contract dan baru diteruskan ke penjual setelah barangnya kamu terima.
      </PanelText>

      <Facts
        items={[
          {
            label: 'Kamu bayar',
            value: <span className="font-medium tabular-nums">{formatRupiah(amount)}</span>,
          },
          {
            label: 'Saldo mIDR kamu',
            value: (
              <span className="tabular-nums">
                {balance.data === undefined ? '–' : formatRupiah(balance.data)}
              </span>
            ),
          },
          { label: 'Berlaku sampai', value: <Deadline at={expiry} now={chainNow} /> },
        ]}
      />

      {balance.data !== undefined && !enough ? (
        <div className="flex flex-col gap-2">
          <Notice>
            Saldo mIDR kamu kurang {formatRupiah(amount - balance.data)}.
            {config.demoMode ? ' Ambil mIDR uji dari faucet, gratis sekali sehari.' : null}
          </Notice>
          {config.demoMode ? (
            <Button
              variant="secondary"
              pending={stage === 'faucet'}
              disabled={!faucetReady || busy}
              onClick={() => {
                void run('faucet', () => claimFaucet(wagmiConfig, account));
              }}
            >
              {faucetReady
                ? `Ambil ${faucetAmount.data === undefined ? 'mIDR uji' : formatRupiah(faucetAmount.data)} dari faucet`
                : `Faucet bisa dipakai lagi ${formatDateTime(fromUnix(faucetAt))}`}
            </Button>
          ) : null}
        </div>
      ) : null}

      {gas.data?.value === 0n ? (
        <Notice tone="bad">
          Wallet ini belum punya ETH untuk biaya gas di jaringan {targetChain.name}.
        </Notice>
      ) : null}

      <ol aria-label="Langkah pembayaran" className="flex flex-col gap-2 text-caption">
        <Step done={approved} active={stage === 'approve'}>
          Izinkan escrow memakai {formatRupiah(amount)} dari saldo mIDR
        </Step>
        <Step done={false} active={stage === 'fund'}>
          Kirim pembayaran ke escrow
        </Step>
      </ol>

      <Button
        variant="accent"
        size="lg"
        className="w-full"
        pending={stage === 'approve' || stage === 'fund'}
        disabled={!enough || busy}
        onClick={pay}
      >
        {stage === 'approve'
          ? 'Setujui izin di wallet'
          : stage === 'fund'
            ? 'Konfirmasi pembayaran di wallet'
            : `Bayar ${formatRupiah(amount)}`}
      </Button>
      {error === null ? null : <Notice tone="bad">{error}</Notice>}
      <p className="text-caption text-ink-mute">
        Pembeli tidak membayar biaya.
        {fee.data === undefined
          ? null
          : ` Biaya ${formatBps(fee.data)} dipotong dari bagian penjual.`}
      </p>
    </div>
  );
}
