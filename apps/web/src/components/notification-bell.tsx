'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useRef, useState } from 'react';

import { useDismiss } from '@/components/ui/use-dismiss';
import { api } from '@/lib/api';
import type { AppNotification, Session } from '@/lib/api-schemas';
import { cx } from '@/lib/cx';
import { formatDateTime } from '@/lib/format';
import { useSession } from '@/lib/session';

/** How often the list is refreshed while a page is open. */
const REFRESH_MS = 10_000;

const notificationsKey = (userId: string) => ['notifications', userId] as const;

/**
 * The signed-in user's notifications, such as "Paket sudah sampai" and "Dana cair". The worker
 * writes them as deals move on chain; this lists them and marks them read.
 */
export function NotificationBell() {
  const { activeSession } = useSession();
  if (activeSession === null) return null;
  return <NotificationMenu key={activeSession.user.id} session={activeSession} />;
}

function NotificationMenu({ session }: { session: Session }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
  }, []);
  useDismiss(ref, open, close);

  const key = notificationsKey(session.user.id);
  const list = useQuery({
    queryKey: key,
    queryFn: () => api.notifications(),
    refetchInterval: REFRESH_MS,
  });
  const markRead = useMutation({
    mutationFn: (ids?: string[]) => api.markNotificationsRead(session, ids),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const unread = list.data?.unreadCount ?? 0;
  const notifications = list.data?.notifications ?? [];

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={unread > 0 ? `Notifikasi, ${String(unread)} belum dibaca` : 'Notifikasi'}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="relative flex size-8 items-center justify-center rounded-control text-ink-soft transition-colors duration-150 ease-out hover:bg-raised hover:text-ink"
      >
        <Bell aria-hidden className="size-[18px]" strokeWidth={1.5} />
        {unread > 0 ? (
          <span
            aria-hidden
            className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-ember px-1 font-mono text-[10px] leading-none text-white tabular-nums ring-2 ring-page"
          >
            {unread > 9 ? '9+' : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Notifikasi"
          className="fixed inset-x-4 top-16 z-30 animate-rise rounded-card border border-line bg-card p-2 shadow-float sm:absolute sm:inset-x-auto sm:right-0 sm:top-[calc(100%+8px)] sm:w-80"
        >
          <div className="flex h-8 items-center justify-between gap-3 pl-2">
            <p className="text-sm font-medium text-ink">Notifikasi</p>
            {unread > 0 ? (
              <button
                type="button"
                disabled={markRead.isPending}
                onClick={() => {
                  markRead.mutate(undefined);
                }}
                className="rounded-control px-2 py-1 text-caption text-ink-soft transition-colors duration-150 ease-out hover:bg-raised hover:text-ink disabled:opacity-50"
              >
                Tandai semua dibaca
              </button>
            ) : null}
          </div>
          <div className="my-1 h-px bg-line" />
          {list.isPending ? (
            <p className="px-2 py-6 text-center text-caption text-ink-mute">Memuat</p>
          ) : list.isError ? (
            <p className="px-2 py-6 text-center text-caption text-ink-mute">
              Notifikasi belum bisa dimuat
            </p>
          ) : notifications.length === 0 ? (
            <p className="px-2 py-6 text-center text-caption text-ink-mute">
              Belum ada notifikasi. Kabar transaksimu muncul di sini.
            </p>
          ) : (
            <ul className="flex max-h-[min(420px,65vh)] flex-col gap-0.5 overflow-y-auto">
              {notifications.map((notification) => (
                <li key={notification.id}>
                  <NotificationItem
                    notification={notification}
                    onOpen={() => {
                      if (notification.readAt === null) markRead.mutate([notification.id]);
                      close();
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

function NotificationItem({
  notification,
  onOpen,
}: {
  notification: AppNotification;
  onOpen: () => void;
}) {
  const unread = notification.readAt === null;
  const content = (
    <>
      <span
        aria-hidden
        className={cx('mt-[7px] size-1.5 shrink-0 rounded-full', unread ? 'bg-ember' : 'bg-line')}
      />
      <span className="min-w-0 flex-1">
        <span className={cx('block text-sm', unread ? 'font-medium text-ink' : 'text-ink-soft')}>
          {notification.title}
          {unread ? <span className="sr-only"> (belum dibaca)</span> : null}
        </span>
        <span className="mt-0.5 block text-caption text-ink-soft">{notification.body}</span>
        <time
          dateTime={notification.createdAt}
          className="mt-1 block text-[11px] leading-4 tabular-nums text-ink-mute"
        >
          {formatDateTime(new Date(notification.createdAt))}
        </time>
      </span>
    </>
  );
  const row = 'flex w-full gap-2.5 rounded-control px-2 py-2.5 text-left';
  if (notification.path === null) return <div className={row}>{content}</div>;
  return (
    <Link
      href={notification.path}
      onClick={onOpen}
      className={cx(row, 'transition-colors duration-150 ease-out hover:bg-raised')}
    >
      {content}
    </Link>
  );
}
