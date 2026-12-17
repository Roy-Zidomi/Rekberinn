'use client';

import {
  characterCount,
  createDealSchema,
  DEAL_AMOUNT_MAX,
  DEAL_AMOUNT_MIN,
  DEAL_CATEGORIES,
  DEAL_DESCRIPTION_MAX_LENGTH,
  DEAL_TITLE_LENGTH,
  formatRupiah,
  groupRupiahDigits,
  offerTypedDataJsonSchema,
  parseRupiah,
  type CreateDealRequest,
  type DealCategory,
  type DealWindows,
} from '@rekberin/shared';
import { signTypedData } from '@wagmi/core';
import { Check, ChevronDown, Circle, ImagePlus, LoaderCircle, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { isAddress, type Address } from 'viem';
import { useConfig, useConnection, useReadContract } from 'wagmi';

import { DealReceipt } from '@/components/deal-receipt';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/field';
import { Notice } from '@/components/ui/notice';
import { WalletGate } from '@/components/wallet-gate';
import { api } from '@/lib/api';
import type { Session } from '@/lib/api-schemas';
import { timeParams } from '@/lib/config';
import { cx } from '@/lib/cx';
import { CATEGORY_LABEL, routeSteps } from '@/lib/deal-status';
import { errorMessage } from '@/lib/errors';
import { escrow, sellerProceeds } from '@/lib/escrow';
import { formatBps, formatDuration, shortAddress } from '@/lib/format';
import { DEAL_PHOTO_MAX_COUNT, photoMimeType, photoProblem, sha256Hex } from '@/lib/photos';
import {
  splitWindow,
  WINDOW_FIELDS,
  WINDOW_UNITS,
  windowBoundsText,
  windowSeconds,
  type WindowInput,
  type WindowName,
  type WindowUnit,
} from '@/lib/windows';

interface PhotoItem {
  key: string;
  file: File;
  url: string;
}

interface Draft {
  id: string;
  publicCode: string;
  /** Photos already uploaded, in order. */
  uploaded: number;
}

type Stage = 'idle' | 'draft' | 'photos' | 'sign' | 'publish';

type FieldName = 'photos' | 'title' | 'description' | 'price' | 'buyer' | WindowName;
type FieldErrors = Partial<Record<FieldName, string>>;

const STAGES: { stage: Exclude<Stage, 'idle'>; label: string }[] = [
  { stage: 'draft', label: 'Simpan draf' },
  { stage: 'photos', label: 'Unggah foto' },
  { stage: 'sign', label: 'Tanda tangan' },
  { stage: 'publish', label: 'Terbitkan' },
];

class UploadFailed extends Error {}

export function CreateDealForm() {
  return (
    <WalletGate purpose="membuat tautan">{(session) => <DealForm session={session} />}</WalletGate>
  );
}

function DealForm({ session }: { session: Session }) {
  const router = useRouter();
  const wagmiConfig = useConfig();
  const { address } = useConnection();
  const fee = useReadContract({ ...escrow, functionName: 'feeBps' });

  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<DealCategory>('gadget');
  const [price, setPrice] = useState('');
  const [buyer, setBuyer] = useState('');
  const [windowInputs, setWindowInputs] = useState<Record<WindowName, WindowInput>>(() => ({
    ship: splitWindow(timeParams.defaultWindows.ship),
    delivery: splitWindow(timeParams.defaultWindows.delivery),
    inspection: splitWindow(timeParams.defaultWindows.inspection),
  }));
  const [showWindows, setShowWindows] = useState(false);
  const [showBuyer, setShowBuyer] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [stage, setStage] = useState<Stage>('idle');
  const [photoIndex, setPhotoIndex] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  // Object URLs of the previews, released when the form goes away.
  const previewUrls = useRef(new Set<string>());
  useEffect(() => {
    const urls = previewUrls.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const locked = draft !== null || stage !== 'idle';
  const amount = parseRupiah(price);
  const windowValues = Object.fromEntries(
    WINDOW_FIELDS.map((field) => [field.name, windowSeconds(windowInputs[field.name])]),
  ) as Record<WindowName, number | null>;

  function addFiles(files: FileList | File[]) {
    const problems: string[] = [];
    const room = DEAL_PHOTO_MAX_COUNT - photos.length;
    const accepted: PhotoItem[] = [];
    for (const file of Array.from(files)) {
      const problem = photoProblem(file);
      if (problem !== null) {
        problems.push(problem);
      } else if (accepted.length < room) {
        const url = URL.createObjectURL(file);
        previewUrls.current.add(url);
        accepted.push({ key: crypto.randomUUID(), file, url });
      } else {
        problems.push(`Maksimal ${String(DEAL_PHOTO_MAX_COUNT)} foto`);
        break;
      }
    }
    setPhotos((current) => [...current, ...accepted]);
    setErrors((current) => ({ ...current, photos: problems[0] }));
  }

  function removePhoto(key: string) {
    const removed = photos.find((photo) => photo.key === key);
    if (removed === undefined) return;
    URL.revokeObjectURL(removed.url);
    previewUrls.current.delete(removed.url);
    setPhotos(photos.filter((photo) => photo.key !== key));
  }

  function onDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    if (!locked) addFiles(event.dataTransfer.files);
  }

  /** Checks the form as the API will, with messages in Indonesian. */
  function validate(): CreateDealRequest | null {
    const next: FieldErrors = {};
    const titleLength = characterCount(title.trim());
    if (titleLength < DEAL_TITLE_LENGTH.min || titleLength > DEAL_TITLE_LENGTH.max) {
      next.title = `Judul ${String(DEAL_TITLE_LENGTH.min)} sampai ${String(DEAL_TITLE_LENGTH.max)} karakter`;
    }
    const descriptionLength = characterCount(description.trim());
    if (descriptionLength === 0) next.description = 'Tulis kondisi dan kelengkapan barang';
    if (descriptionLength > DEAL_DESCRIPTION_MAX_LENGTH)
      next.description = 'Maksimal 5.000 karakter';
    if (amount === null || amount < DEAL_AMOUNT_MIN || amount > DEAL_AMOUNT_MAX) {
      next.price = `Harga antara ${formatRupiah(DEAL_AMOUNT_MIN)} dan ${formatRupiah(DEAL_AMOUNT_MAX)}`;
    }
    let buyerAddress: Address | undefined;
    const typedBuyer = buyer.trim();
    if (typedBuyer !== '') {
      if (!isAddress(typedBuyer, { strict: false })) {
        next.buyer = 'Alamat wallet tidak valid';
      } else if (typedBuyer.toLowerCase() === session.user.walletAddress) {
        next.buyer = 'Tidak bisa memakai wallet kamu sendiri';
      } else {
        buyerAddress = typedBuyer.toLowerCase() as Address;
      }
    }
    const windows: Partial<DealWindows> = {};
    for (const field of WINDOW_FIELDS) {
      const seconds = windowValues[field.name];
      if (seconds === null || seconds < timeParams.minWindow || seconds > timeParams.maxWindow) {
        next[field.name] = windowBoundsText(timeParams.minWindow, timeParams.maxWindow);
      } else {
        windows[field.name] = seconds;
      }
    }

    setErrors(next);
    if (next.ship !== undefined || next.delivery !== undefined || next.inspection !== undefined) {
      setShowWindows(true);
    }
    if (next.buyer !== undefined) setShowBuyer(true);
    if (Object.keys(next).length > 0 || amount === null) {
      return null;
    }
    const body: CreateDealRequest = {
      title: title.trim(),
      description: description.trim(),
      category,
      amount: amount.toString(),
      windows,
      ...(buyerAddress === undefined ? {} : { buyerAddress }),
    };
    // The same schema the API applies, as a last check.
    return createDealSchema(timeParams).safeParse(body).success ? body : null;
  }

  async function publish() {
    setFailure(null);
    if (address === undefined) return;
    let current = draft;
    let body: CreateDealRequest | null = null;
    if (current === null) {
      body = validate();
      if (body === null) return;
    }
    try {
      if (current === null && body !== null) {
        setStage('draft');
        const deal = await api.createDeal(session, body);
        current = { id: deal.id, publicCode: deal.publicCode, uploaded: 0 };
        setDraft(current);
      }
      if (current === null) return;

      for (let index = current.uploaded; index < photos.length; index++) {
        const photo = photos[index];
        if (photo === undefined) break;
        setStage('photos');
        setPhotoIndex(index);
        const bytes = await photo.file.arrayBuffer();
        const added = await api.addPhoto(session, current.id, {
          mimeType: photoMimeType(photo.file.type) ?? 'image/jpeg',
          sha256: await sha256Hex(bytes),
          sizeBytes: bytes.byteLength,
          position: index,
        });
        const upload = await fetch(added.upload.url, {
          method: added.upload.method,
          headers: added.upload.headers,
          body: bytes,
        });
        if (!upload.ok) throw new UploadFailed(`Upload failed with HTTP ${String(upload.status)}`);
        current = { ...current, uploaded: index + 1 };
        setDraft(current);
      }

      setStage('sign');
      const offer = await api.offer(current.id);
      const typedData = offerTypedDataJsonSchema.parse(offer.typedData);
      const signature = await signTypedData(wagmiConfig, { account: address, ...typedData });

      setStage('publish');
      await api.signOffer(session, current.id, signature);
      router.push(`/d/${current.publicCode}/bagikan`);
    } catch (error) {
      setStage('idle');
      setFailure(
        error instanceof UploadFailed
          ? 'Foto gagal diunggah. Periksa koneksi lalu lanjutkan.'
          : errorMessage(error),
      );
    }
  }

  function startOver() {
    setDraft(null);
    setFailure(null);
  }

  const feeBps = fee.data;
  const proceeds = amount === null || feeBps === undefined ? null : sellerProceeds(amount, feeBps);
  const amountInRange = amount !== null && amount >= DEAL_AMOUNT_MIN && amount <= DEAL_AMOUNT_MAX;
  const receiptLines = [
    { label: 'Penjual', value: shortAddress(session.user.walletAddress), mono: true },
    ...WINDOW_FIELDS.map((field) => {
      const seconds = windowValues[field.name];
      return { label: field.label, value: seconds === null ? '–' : formatDuration(seconds) };
    }),
    {
      label: 'Kamu terima',
      value:
        proceeds === null || feeBps === undefined
          ? '–'
          : `${formatRupiah(proceeds)} (biaya ${formatBps(feeBps)})`,
    },
  ];
  const stageIndex = STAGES.findIndex((item) => item.stage === stage);

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_380px] lg:gap-12">
      <form
        noValidate
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          void publish();
        }}
      >
        <section className="flex flex-col gap-2">
          <p className="text-sm font-medium text-ink">Foto barang</p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {photos.map((photo, index) => (
              <div
                key={photo.key}
                className="relative aspect-square overflow-hidden rounded-control border border-line bg-raised"
              >
                {/* Local previews (object URLs) of files the seller just picked. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photo.url}
                  alt={`Foto ${String(index + 1)}`}
                  className="size-full object-cover"
                />
                {index === 0 ? (
                  <span className="absolute bottom-1.5 left-1.5 rounded-[5px] bg-ink/80 px-1.5 text-[11px] leading-[18px] text-white">
                    Sampul
                  </span>
                ) : null}
                {locked ? null : (
                  <button
                    type="button"
                    aria-label={`Hapus foto ${String(index + 1)}`}
                    onClick={() => {
                      removePhoto(photo.key);
                    }}
                    className="absolute right-1.5 top-1.5 flex size-7 items-center justify-center rounded-full bg-card/90 text-ink shadow-card transition-colors duration-150 ease-out hover:bg-card"
                  >
                    <X aria-hidden className="size-4" strokeWidth={1.75} />
                  </button>
                )}
              </div>
            ))}
            {photos.length < DEAL_PHOTO_MAX_COUNT && !locked ? (
              <label
                htmlFor="photos"
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => {
                  setDragging(false);
                }}
                onDrop={onDrop}
                className={cx(
                  'flex aspect-square cursor-pointer flex-col items-center justify-center gap-1.5 rounded-control border border-dashed text-center text-caption transition-colors duration-150 ease-out has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-ember',
                  dragging
                    ? 'border-ember bg-ember-wash text-ember-deep'
                    : 'border-line-strong bg-card text-ink-mute hover:bg-raised',
                )}
              >
                <ImagePlus aria-hidden className="size-5" strokeWidth={1.5} />
                <span>{photos.length === 0 ? 'Tambah foto' : 'Tambah'}</span>
                <input
                  id="photos"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="sr-only"
                  onChange={(event) => {
                    if (event.target.files !== null) addFiles(event.target.files);
                    event.target.value = '';
                  }}
                />
              </label>
            ) : null}
          </div>
          {errors.photos ? (
            <p className="text-caption text-bad">{errors.photos}</p>
          ) : (
            <p className="text-caption text-ink-mute">
              Sampai {String(DEAL_PHOTO_MAX_COUNT)} foto JPG, PNG, atau WebP, masing-masing maksimal
              10 MB. Foto ikut dikunci di syarat transaksi.
            </p>
          )}
        </section>

        <Field label="Judul" htmlFor="title" error={errors.title}>
          <Input
            id="title"
            value={title}
            maxLength={DEAL_TITLE_LENGTH.max}
            placeholder="Contoh: iPhone 13 128GB, baterai 89%"
            disabled={locked}
            aria-invalid={errors.title !== undefined || undefined}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
        </Field>

        <Field
          label="Deskripsi"
          htmlFor="description"
          error={errors.description}
          hint="Kondisi, kelengkapan, dan minus barang. Deskripsi ini jadi acuan kalau ada sengketa."
        >
          <Textarea
            id="description"
            value={description}
            rows={4}
            disabled={locked}
            aria-invalid={errors.description !== undefined || undefined}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </Field>

        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium text-ink">Kategori</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {DEAL_CATEGORIES.map((value) => (
              <label
                key={value}
                className={cx(
                  'inline-flex h-9 cursor-pointer items-center rounded-control border px-3 text-sm transition-colors duration-150 ease-out has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ember',
                  category === value
                    ? 'border-ink bg-ink text-white'
                    : 'border-line-strong bg-card text-ink-soft hover:bg-raised hover:text-ink',
                  locked && 'pointer-events-none opacity-60',
                )}
              >
                <input
                  type="radio"
                  name="category"
                  value={value}
                  checked={category === value}
                  disabled={locked}
                  className="sr-only"
                  onChange={() => {
                    setCategory(value);
                  }}
                />
                {CATEGORY_LABEL[value]}
              </label>
            ))}
          </div>
        </fieldset>

        <Field
          label="Harga"
          htmlFor="price"
          error={errors.price}
          hint={
            amountInRange && proceeds !== null && feeBps !== undefined ? (
              <>
                Pembeli membayar tepat {formatRupiah(amount)}. Kamu terima{' '}
                <span className="font-medium tabular-nums text-ink">{formatRupiah(proceeds)}</span>{' '}
                setelah biaya {formatBps(feeBps)}.
              </>
            ) : (
              `${formatRupiah(DEAL_AMOUNT_MIN)} sampai ${formatRupiah(DEAL_AMOUNT_MAX)}. Biaya dipotong dari bagianmu, bukan dari pembeli.`
            )
          }
        >
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-body text-ink-mute">
              Rp
            </span>
            <Input
              id="price"
              inputMode="numeric"
              autoComplete="off"
              placeholder="6.500.000"
              value={price}
              disabled={locked}
              aria-invalid={errors.price !== undefined || undefined}
              className="pl-10 tabular-nums"
              onChange={(event) => {
                setPrice(groupRupiahDigits(event.target.value));
              }}
            />
          </div>
        </Field>

        <details
          open={showWindows}
          onToggle={(event) => {
            setShowWindows(event.currentTarget.open);
          }}
          className="group rounded-card border border-line bg-card"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-card px-4 py-3 [&::-webkit-details-marker]:hidden">
            <span>
              <span className="block text-sm font-medium text-ink">Waktu</span>
              <span className="block text-caption text-ink-mute">
                {WINDOW_FIELDS.map((field) => {
                  const seconds = windowValues[field.name];
                  return `${field.label} ${seconds === null ? '–' : formatDuration(seconds)}`;
                }).join(' · ')}
              </span>
            </span>
            <ChevronDown
              aria-hidden
              className="size-4 shrink-0 text-ink-mute transition-transform duration-200 ease-out group-open:rotate-180"
              strokeWidth={1.5}
            />
          </summary>
          <div className="flex flex-col gap-5 border-t border-line px-4 py-4">
            {WINDOW_FIELDS.map((field) => (
              <div key={field.name} className="flex flex-col gap-2">
                <label htmlFor={`window-${field.name}`} className="text-sm font-medium text-ink">
                  {field.label}
                </label>
                <div className="flex gap-2">
                  <Input
                    id={`window-${field.name}`}
                    inputMode="numeric"
                    value={windowInputs[field.name].amount}
                    disabled={locked}
                    aria-invalid={errors[field.name] !== undefined || undefined}
                    className="w-24 tabular-nums"
                    onChange={(event) => {
                      const amountText = event.target.value;
                      setWindowInputs((current) => ({
                        ...current,
                        [field.name]: { ...current[field.name], amount: amountText },
                      }));
                    }}
                  />
                  <div className="relative">
                    <Select
                      aria-label={`Satuan ${field.label.toLowerCase()}`}
                      value={windowInputs[field.name].unit}
                      disabled={locked}
                      className="w-28"
                      onChange={(event) => {
                        const unit = event.target.value as WindowUnit;
                        setWindowInputs((current) => ({
                          ...current,
                          [field.name]: { ...current[field.name], unit },
                        }));
                      }}
                    >
                      {Object.keys(WINDOW_UNITS).map((unit) => (
                        <option key={unit} value={unit}>
                          {unit}
                        </option>
                      ))}
                    </Select>
                    <ChevronDown
                      aria-hidden
                      className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-mute"
                      strokeWidth={1.5}
                    />
                  </div>
                </div>
                <p
                  className={cx(
                    'text-caption',
                    errors[field.name] === undefined ? 'text-ink-mute' : 'text-bad',
                  )}
                >
                  {errors[field.name] ?? field.hint}
                </p>
              </div>
            ))}
          </div>
        </details>

        <details
          open={showBuyer}
          onToggle={(event) => {
            setShowBuyer(event.currentTarget.open);
          }}
          className="group rounded-card border border-line bg-card"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-card px-4 py-3 [&::-webkit-details-marker]:hidden">
            <span>
              <span className="block text-sm font-medium text-ink">Pembeli tertentu</span>
              <span className="block text-caption text-ink-mute">
                {buyer.trim() === ''
                  ? 'Siapa pun yang punya tautan bisa membayar'
                  : shortAddress(buyer.trim())}
              </span>
            </span>
            <ChevronDown
              aria-hidden
              className="size-4 shrink-0 text-ink-mute transition-transform duration-200 ease-out group-open:rotate-180"
              strokeWidth={1.5}
            />
          </summary>
          <div className="border-t border-line px-4 py-4">
            <Field
              label="Alamat wallet pembeli"
              htmlFor="buyer"
              error={errors.buyer}
              hint="Opsional. Kalau diisi, hanya wallet ini yang bisa membayar tautannya."
            >
              <Input
                id="buyer"
                value={buyer}
                placeholder="0x…"
                autoComplete="off"
                spellCheck={false}
                disabled={locked}
                aria-invalid={errors.buyer !== undefined || undefined}
                className="font-mono text-sm"
                onChange={(event) => {
                  setBuyer(event.target.value);
                }}
              />
            </Field>
          </div>
        </details>

        <div className="flex flex-col gap-3 border-t border-line pt-6">
          {failure === null ? null : <Notice tone="bad">{failure}</Notice>}
          {draft !== null && stage === 'idle' ? (
            <Notice>
              Draf tersimpan dengan kode{' '}
              <span className="font-mono text-ink">{draft.publicCode}</span>. Lanjutkan untuk
              menandatangani penawaran, atau{' '}
              <button type="button" onClick={startOver} className="underline underline-offset-2">
                ubah isian
              </button>
              .
            </Notice>
          ) : null}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Button type="submit" size="lg" pending={stage !== 'idle'} className="sm:min-w-56">
              {stage === 'idle'
                ? draft === null
                  ? 'Terbitkan tautan'
                  : 'Lanjutkan'
                : stage === 'photos'
                  ? `Mengunggah foto ${String(photoIndex + 1)} dari ${String(photos.length)}`
                  : stage === 'sign'
                    ? 'Tanda tangani di wallet'
                    : stage === 'publish'
                      ? 'Menerbitkan tautan'
                      : 'Menyimpan draf'}
            </Button>
            <p className="text-caption text-ink-mute">
              Wallet meminta tanda tangan penawaran. Gratis, tanpa biaya gas.
            </p>
          </div>
          {stage === 'idle' ? null : (
            <ol
              aria-label="Proses penerbitan"
              className="flex flex-wrap gap-x-4 gap-y-1 text-caption"
            >
              {STAGES.map((item, index) => (
                <li
                  key={item.stage}
                  className={cx(
                    'flex items-center gap-1.5',
                    index <= stageIndex ? 'text-ink' : 'text-ink-mute',
                  )}
                >
                  {index < stageIndex ? (
                    <Check aria-hidden className="size-3.5 text-ok" strokeWidth={2} />
                  ) : index === stageIndex ? (
                    <LoaderCircle
                      aria-hidden
                      className="size-3.5 animate-spin text-ember"
                      strokeWidth={2}
                    />
                  ) : (
                    <Circle aria-hidden className="size-3.5" strokeWidth={1.5} />
                  )}
                  {item.label}
                </li>
              ))}
            </ol>
          )}
        </div>
      </form>

      <aside className="hidden lg:block" aria-label="Pratinjau tautan">
        <div className="sticky top-20 flex flex-col gap-3">
          <p className="text-caption text-ink-mute">Pratinjau yang dilihat pembeli</p>
          <DealReceipt
            category={CATEGORY_LABEL[category]}
            code={draft?.publicCode ?? 'draf'}
            status={{ tone: 'live', label: 'Menunggu pembayaran' }}
            title={title.trim() === '' ? 'Judul barang' : title.trim()}
            amount={amount ?? 0n}
            steps={routeSteps('awaiting_payment')}
            lines={receiptLines}
            media={
              photos[0] === undefined ? (
                <div className="flex aspect-[4/3] items-center justify-center bg-raised text-caption text-ink-mute">
                  Foto pertama jadi sampul
                </div>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={photos[0].url} alt="" className="aspect-[4/3] w-full object-cover" />
              )
            }
          />
        </div>
      </aside>
    </div>
  );
}
