import { Notice } from '@/components/ui/notice';
import type { ShipmentView } from '@/lib/api-schemas';
import { timeParams } from '@/lib/config';
import { cx } from '@/lib/cx';
import { formatDateTime, formatDuration } from '@/lib/format';

/**
 * Where the parcel stands for the timeline: still followed by the oracle, delivered by the
 * courier's account, or no longer followed because the deal moved on without a delivery.
 */
export type TrackingPhase = 'tracking' | 'delivered' | 'stopped';

const LATEST_DOT: Record<TrackingPhase, string> = {
  tracking: 'border-[3px] border-ember bg-card',
  delivered: 'bg-ok',
  stopped: 'bg-ink-mute',
};

/**
 * The courier's history of the parcel as the oracle reads it, newest first. Only the deal's
 * parties see it: the API leaves the shipment out for anyone else, since the history may name
 * whoever received the parcel.
 */
export function TrackingTimeline({
  shipment,
  phase,
  className,
}: {
  shipment: ShipmentView;
  phase: TrackingPhase;
  className?: string;
}) {
  const events = [...shipment.events].reverse();

  return (
    <section
      aria-labelledby="tracking-title"
      className={cx('rounded-card border border-line bg-card px-5 py-5 sm:px-6', className)}
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="tracking-title" className="text-sm font-medium text-ink">
          Pelacakan paket
        </h2>
        <p className="text-caption tabular-nums text-ink-mute">
          {shipment.lastCheckedAt === null
            ? 'Belum dicek'
            : `Dicek ${formatDateTime(new Date(shipment.lastCheckedAt))}`}
        </p>
      </div>

      {shipment.status === 'invalid' ? (
        <Notice tone="bad" className="mt-3">
          Oracle menilai resi ini tidak valid, jadi sengketa dibuka otomatis. Dana tetap terkunci di
          escrow.
        </Notice>
      ) : null}

      {events.length === 0 ? (
        <p className="mt-2 text-caption text-ink-mute">
          {phase === 'tracking'
            ? `Belum ada kabar dari kurir. Oracle mengecek resinya tiap ${formatDuration(timeParams.trackingInterval)}.`
            : 'Kurir tidak mencatat riwayat untuk resi ini.'}
        </p>
      ) : (
        <ol aria-label="Riwayat kurir" className="mt-4 flex flex-col">
          {events.map((event, index) => {
            const latest = index === 0;
            return (
              <li
                key={`${event.occurredAt}:${event.description}`}
                className="relative flex gap-3 pb-4 last:pb-0"
              >
                {index === events.length - 1 ? null : (
                  <span
                    aria-hidden
                    className="absolute bottom-0 left-[5px] top-[18px] w-px bg-line-strong"
                  />
                )}
                <span
                  aria-hidden
                  className={cx(
                    'relative mt-[5px] size-[11px] shrink-0 rounded-full',
                    latest ? LATEST_DOT[phase] : 'bg-line-strong',
                  )}
                />
                <div className="min-w-0 flex-1">
                  <p className={cx('text-sm', latest ? 'font-medium text-ink' : 'text-ink-soft')}>
                    {event.description}
                  </p>
                  <p className="mt-0.5 text-caption tabular-nums text-ink-mute">
                    <time dateTime={event.occurredAt}>
                      {formatDateTime(new Date(event.occurredAt))}
                    </time>
                    {event.location === null ? null : ` · ${event.location}`}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
