'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { errorMessage } from '@/lib/errors';

interface ConfirmActionProps {
  /** The button that opens the confirmation. */
  label: string;
  variant?: 'primary' | 'accent' | 'secondary' | 'danger';
  /** A full-width button, or a quiet text link for an action that should not invite a tap. */
  opener?: 'button' | 'link';
  /** The question, e.g. "Teruskan dana ke penjual?". */
  title: string;
  /** What happens, in a sentence or two. */
  body: ReactNode;
  confirmLabel: string;
  /** Shown while `onConfirm` runs, e.g. "Konfirmasi di wallet". */
  pendingLabel: string;
  onConfirm: () => Promise<unknown>;
}

/**
 * A button for an action that moves money and cannot be undone. The first press asks, in place,
 * what will happen; the second runs it.
 */
export function ConfirmAction({
  label,
  variant = 'primary',
  opener = 'button',
  title,
  body,
  confirmLabel,
  pendingLabel,
  onConfirm,
}: ConfirmActionProps) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) confirmButton.current?.focus();
  }, [open]);

  async function confirm() {
    setPending(true);
    setError(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  if (!open && opener === 'link') {
    return (
      <button
        type="button"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        className="self-start text-caption text-ink-mute underline decoration-line-strong underline-offset-4 transition-colors duration-150 ease-out hover:text-bad hover:decoration-bad"
      >
        {label}
      </button>
    );
  }
  if (!open) {
    return (
      <Button
        variant={variant}
        size="lg"
        className="w-full"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        {label}
      </Button>
    );
  }

  return (
    <div
      role="group"
      aria-label={title}
      className="animate-rise rounded-control border border-line-strong bg-card p-4"
    >
      <p className="font-medium text-ink">{title}</p>
      <div className="mt-1 text-caption text-ink-soft">{body}</div>
      <div className="mt-4 flex gap-2">
        <Button
          ref={confirmButton}
          variant={variant}
          className="flex-1"
          pending={pending}
          onClick={() => {
            void confirm();
          }}
        >
          {pending ? pendingLabel : confirmLabel}
        </Button>
        <Button
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setOpen(false);
          }}
        >
          Kembali
        </Button>
      </div>
      {error === null ? null : (
        <Notice tone="bad" className="mt-3">
          {error}
        </Notice>
      )}
    </div>
  );
}
