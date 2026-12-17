import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import type { ReactNode } from 'react';

import { cx } from '@/lib/cx';

type Tone = 'info' | 'ok' | 'bad';

const TONES: Record<Tone, { box: string; icon: ReactNode }> = {
  info: {
    box: 'border-line bg-raised text-ink-soft',
    icon: <Info aria-hidden className="size-4 shrink-0 text-ink-mute" strokeWidth={1.75} />,
  },
  ok: {
    box: 'border-ok/15 bg-ok-wash text-ok',
    icon: <CircleCheck aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />,
  },
  bad: {
    box: 'border-bad/15 bg-bad-wash text-bad',
    icon: <CircleAlert aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />,
  },
};

/** A short inline message. Errors are announced to screen readers. */
export function Notice({
  tone = 'info',
  children,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  className?: string;
}) {
  const { box, icon } = TONES[tone];
  return (
    <div
      role={tone === 'bad' ? 'alert' : 'status'}
      className={cx(
        'flex items-start gap-2.5 rounded-control border px-3 py-2.5 text-caption',
        box,
        className,
      )}
    >
      <span className="mt-0.5">{icon}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
