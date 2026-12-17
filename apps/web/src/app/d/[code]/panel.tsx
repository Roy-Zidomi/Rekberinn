import { Check, Circle, LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';

import { cx } from '@/lib/cx';

/** The heading and explanation at the top of the action panel. */
export function PanelText({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div>
      <h2 className="text-lg font-medium text-ink">{title}</h2>
      {children === undefined ? null : <div className="mt-1 text-sm text-ink-soft">{children}</div>}
    </div>
  );
}

/** A few label and value rows on a raised surface. */
export function Facts({ items }: { items: { label: string; value: ReactNode }[] }) {
  if (items.length === 0) return null;
  return (
    <dl className="flex flex-col divide-y divide-line rounded-control bg-raised text-caption">
      {items.map((item) => (
        <div key={item.label} className="flex items-baseline justify-between gap-4 px-3 py-2.5">
          <dt className="shrink-0 text-ink-mute">{item.label}</dt>
          <dd className="min-w-0 text-right text-ink">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One step of a sequence the wallet walks through, such as approve then pay. */
export function Step({
  done,
  active,
  children,
}: {
  done: boolean;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <li className={cx('flex items-center gap-2', done || active ? 'text-ink' : 'text-ink-mute')}>
      {done ? (
        <Check aria-hidden className="size-4 shrink-0 text-ok" strokeWidth={2} />
      ) : active ? (
        <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin text-ember" />
      ) : (
        <Circle aria-hidden className="size-4 shrink-0" strokeWidth={1.5} />
      )}
      <span>{children}</span>
    </li>
  );
}
