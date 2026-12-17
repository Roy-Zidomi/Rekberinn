import type { ComponentProps, ReactNode } from 'react';

import { cx } from '@/lib/cx';

const CONTROL =
  'w-full rounded-control border border-line-strong bg-card px-3 text-body text-ink transition-[border-color,box-shadow] duration-150 ease-out placeholder:text-ink-mute hover:border-ink/30 focus:border-ink focus:outline-none focus:ring-4 focus:ring-ink/6 aria-invalid:border-bad aria-invalid:focus:ring-bad/10 disabled:bg-raised disabled:text-ink-soft';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cx(CONTROL, 'h-11', className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea className={cx(CONTROL, 'min-h-28 py-2.5', className)} {...props} />;
}

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cx(CONTROL, 'h-11 appearance-none pr-9', className)} {...props} />;
}

interface FieldProps {
  label: string;
  htmlFor: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
  className?: string;
}

/** A label, its control, and either a hint or an error below. */
export function Field({ label, htmlFor, hint, error, children, className }: FieldProps) {
  return (
    <div className={cx('flex flex-col gap-2', className)}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-ink">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} className="text-caption text-bad">
          {error}
        </p>
      ) : hint ? (
        <p className="text-caption text-ink-mute">{hint}</p>
      ) : null}
    </div>
  );
}
