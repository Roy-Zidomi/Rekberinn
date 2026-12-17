import { formatCountdown, formatDateTime, fromUnix } from '@/lib/format';

/** A deadline and, once the clock is known, the time left: `17 Des 11.42 · 4:05`. */
export function Deadline({ at, now }: { at: number; now: number | null }) {
  const left = now === null ? null : at - now;
  return (
    <span className="tabular-nums">
      {formatDateTime(fromUnix(at))}
      {left === null ? null : left > 0 ? (
        <span className="font-mono text-ink-mute"> · {formatCountdown(left)}</span>
      ) : (
        <span className="text-ink-mute"> · lewat</span>
      )}
    </span>
  );
}
