import { cx } from '@/lib/cx';
import type { RouteStep } from '@/lib/deal-status';

const STATE_TEXT = { done: 'selesai', current: 'sekarang', todo: 'belum' } as const;

function dotClass(step: RouteStep): string {
  if (step.state === 'done') return step.alternate ? 'bg-ink-soft' : 'bg-ink';
  if (step.state === 'current') {
    return cx('border-[3px] bg-card', step.alternate ? 'border-bad' : 'border-ember');
  }
  return 'border-2 border-line-strong bg-card';
}

/** The leg from one stop to the next: travelled, being travelled, or still ahead. */
function legClass(next: RouteStep): string {
  if (next.state === 'done') return 'border-ink';
  if (next.state === 'current') return next.alternate ? 'border-bad' : 'border-ember';
  return 'border-dashed border-line-strong';
}

/**
 * The route a parcel travels, from payment to the money reaching the seller. The signature of the
 * deal screens: it appears on every deal card and nowhere else.
 */
export function RouteTracker({ steps }: { steps: RouteStep[] }) {
  return (
    <ol aria-label="Perjalanan transaksi" className="grid grid-cols-4">
      {steps.map((step, index) => {
        const next = steps[index + 1];
        return (
          <li key={step.label} className="relative flex flex-col items-center text-center">
            {next === undefined ? null : (
              <span
                aria-hidden
                className={cx(
                  'absolute left-1/2 top-[6px] w-full border-t-2 transition-colors duration-300 ease-out',
                  legClass(next),
                )}
              />
            )}
            <span
              aria-hidden
              className={cx(
                'relative size-3.5 rounded-full ring-4 ring-card transition-colors duration-300 ease-out',
                dotClass(step),
              )}
            />
            <span
              className={cx(
                'mt-2 text-caption',
                step.state === 'todo' ? 'text-ink-mute' : 'text-ink',
                step.state === 'current' && 'font-medium',
              )}
            >
              {step.label}
              <span className="sr-only">, {STATE_TEXT[step.state]}</span>
            </span>
            <span className="mt-0.5 min-h-4 whitespace-pre-line font-mono text-[11px] leading-4 text-ink-mute">
              {step.time ?? ''}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
