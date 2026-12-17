'use client';

import {
  COURIERS,
  DESTINATION_CITY_MAX_LENGTH,
  registerShipmentSchema,
  type CourierCode,
} from '@rekberin/shared';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { Address } from 'viem';
import { useConfig } from 'wagmi';

import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/field';
import { Notice } from '@/components/ui/notice';
import { api } from '@/lib/api';
import type { PublicDealView, Session } from '@/lib/api-schemas';
import { config } from '@/lib/config';
import { errorMessage } from '@/lib/errors';
import { markShipped } from '@/lib/escrow';

import { Step } from './panel';

type Stage = 'idle' | 'register' | 'chain';

/**
 * The seller enters the courier, the tracking number (resi) and, if they like, the destination
 * city on the label. The API stores the resi encrypted and returns its hash, which `markShipped`
 * records on chain. Sending the same resi again returns the same hash, so a wallet refusal can
 * simply be retried.
 */
export function ShipForm({
  session,
  view,
  account,
  ready,
  onShipped,
}: {
  session: Session;
  view: PublicDealView;
  account: Address;
  /** False until the server has recorded the payment, which trails the chain by a few seconds. */
  ready: boolean;
  onShipped: () => Promise<unknown>;
}) {
  const wagmiConfig = useConfig();
  const [courier, setCourier] = useState<CourierCode>(view.shipment?.courierCode ?? 'jne');
  const [trackingNumber, setTrackingNumber] = useState(view.shipment?.trackingNumber ?? '');
  const [city, setCity] = useState(view.shipment?.destinationCity ?? '');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [cityError, setCityError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>('idle');

  async function submit() {
    const input = registerShipmentSchema.safeParse({
      courierCode: courier,
      trackingNumber,
      destinationCity: city,
    });
    const failed = new Set(input.error?.issues.map((issue) => issue.path[0]));
    setFieldError(
      failed.has('trackingNumber')
        ? 'Nomor resi 6 sampai 40 karakter: huruf, angka, atau tanda hubung'
        : null,
    );
    setCityError(
      failed.has('destinationCity')
        ? `Paling banyak ${String(DESTINATION_CITY_MAX_LENGTH)} karakter: huruf, angka, spasi, dan . , ' ( ) / -`
        : null,
    );
    if (!input.success) return;
    setError(null);
    try {
      setStage('register');
      const { destinationCity, ...parcel } = input.data;
      const { trackingHash } = await api.registerShipment(session, view.id, {
        ...parcel,
        ...(destinationCity === null ? {} : { destinationCity }),
      });
      setStage('chain');
      await markShipped(wagmiConfig, account, view.onchainDealId, trackingHash);
      await onShipped();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setStage('idle');
    }
  }

  return (
    <form
      noValidate
      aria-label="Kirim paket"
      className="flex flex-col gap-4 border-t border-line pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label="Kurir" htmlFor="courier">
        <div className="relative">
          <Select
            id="courier"
            value={courier}
            disabled={stage !== 'idle'}
            onChange={(event) => {
              const code = COURIERS.find((item) => item.code === event.target.value)?.code;
              if (code !== undefined) setCourier(code);
            }}
          >
            {COURIERS.map((item) => (
              <option key={item.code} value={item.code}>
                {item.name}
              </option>
            ))}
          </Select>
          <ChevronDown
            aria-hidden
            className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-mute"
            strokeWidth={1.5}
          />
        </div>
      </Field>
      <Field
        label="Nomor resi"
        htmlFor="tracking-number"
        error={fieldError}
        hint="Disimpan terenkripsi dan hanya terlihat oleh kamu dan pembeli. Di blockchain cuma tercatat sidik jarinya."
      >
        <Input
          id="tracking-number"
          value={trackingNumber}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder={config.demoMode ? 'DEMO-OK-12345' : 'CGK2104458812'}
          disabled={stage !== 'idle'}
          aria-invalid={fieldError !== null || undefined}
          className="font-mono uppercase placeholder:normal-case"
          onChange={(event) => {
            setTrackingNumber(event.target.value);
          }}
        />
      </Field>
      <Field
        label="Kota tujuan (opsional)"
        htmlFor="destination-city"
        error={cityError}
        hint="Tulis seperti di label kurir. Oracle mencocokkannya dengan data kurir, dan pembeli melihatnya di halaman ini."
      >
        <Input
          id="destination-city"
          value={city}
          autoComplete="off"
          placeholder="Kota Bandung"
          maxLength={DESTINATION_CITY_MAX_LENGTH}
          disabled={stage !== 'idle'}
          aria-invalid={cityError !== null || undefined}
          onChange={(event) => {
            setCity(event.target.value);
          }}
        />
      </Field>
      {stage === 'idle' ? null : (
        <ol aria-label="Proses pengiriman" className="flex flex-col gap-2 text-caption">
          <Step done={stage === 'chain'} active={stage === 'register'}>
            Simpan resi terenkripsi
          </Step>
          <Step done={false} active={stage === 'chain'}>
            Catat pengiriman di escrow
          </Step>
        </ol>
      )}
      {ready || stage !== 'idle' ? null : (
        <p className="text-caption text-ink-mute">
          Pembayaran sedang dicatat server. Tombol ini aktif dalam beberapa detik.
        </p>
      )}
      <Button
        type="submit"
        size="lg"
        className="w-full"
        pending={stage !== 'idle'}
        disabled={!ready}
      >
        {stage === 'register'
          ? 'Menyimpan resi'
          : stage === 'chain'
            ? 'Konfirmasi di wallet'
            : 'Tandai sudah dikirim'}
      </Button>
      {error === null ? null : <Notice tone="bad">{error}</Notice>}
    </form>
  );
}
