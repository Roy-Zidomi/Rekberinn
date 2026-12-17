import { formatRupiah } from '@rekberin/shared';
import type { ReactNode } from 'react';

import { RouteTracker } from '@/components/route-tracker';
import { cx } from '@/lib/cx';
import type { RouteStep, StatusTone } from '@/lib/deal-status';

const TONE_DOT: Record<StatusTone, string> = {
  quiet: 'bg-ink-mute',
  live: 'bg-ember',
  ok: 'bg-ok',
  bad: 'bg-bad',
};

export function StatusTag({ tone, label }: { tone: StatusTone; label: string }) {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-[6px] border border-line bg-card px-2 text-caption text-ink">
      <span aria-hidden className={cx('size-1.5 rounded-full', TONE_DOT[tone])} />
      {label}
    </span>
  );
}

export interface ReceiptLine {
  label: string;
  value: ReactNode;
  mono?: boolean;
}

interface DealReceiptProps {
  category: string;
  code: string;
  status: { tone: StatusTone; label: string };
  title: string;
  /** mIDR base units. */
  amount: string | bigint;
  steps: RouteStep[];
  lines: ReceiptLine[];
  /** Shown above the text, e.g. the listing photos. */
  media?: ReactNode;
  className?: string;
}

/**
 * A deal as a paper receipt (nota): the item and its price, the route of the parcel, and the
 * terms below the tear line.
 */
export function DealReceipt({
  category,
  code,
  status,
  title,
  amount,
  steps,
  lines,
  media,
  className,
}: DealReceiptProps) {
  return (
    <article
      className={cx(
        'overflow-hidden rounded-card border border-line bg-card shadow-card',
        className,
      )}
    >
      {media}
      <div className="px-5 pb-5 pt-5 sm:px-6 sm:pt-6">
        <div className="flex items-center justify-between gap-3">
          <p className="text-caption text-ink-mute">
            {category} · <span className="font-mono">{code}</span>
          </p>
          <StatusTag tone={status.tone} label={status.label} />
        </div>
        <h2 className="mt-3 text-xl font-medium text-ink">{title}</h2>
        <p className="mt-1.5 text-[32px] font-medium leading-none tabular-nums text-ink">
          {formatRupiah(amount)}
        </p>
        <div className="mt-6">
          <RouteTracker steps={steps} />
        </div>
      </div>
      <div aria-hidden className="relative mx-5 border-t border-dashed border-line-strong sm:mx-6">
        <span className="absolute -left-7 -top-2 size-4 rounded-full border border-line bg-page sm:-left-8" />
        <span className="absolute -right-7 -top-2 size-4 rounded-full border border-line bg-page sm:-right-8" />
      </div>
      <dl className="flex flex-col gap-2.5 px-5 py-4 sm:px-6 sm:py-5">
        {lines.map((line) => (
          <div key={line.label} className="flex items-baseline justify-between gap-4 text-caption">
            <dt className="shrink-0 text-ink-mute">{line.label}</dt>
            <dd className={cx('min-w-0 text-right text-ink', line.mono && 'font-mono')}>
              {line.value}
            </dd>
          </div>
        ))}
      </dl>
    </article>
  );
}
