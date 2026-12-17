/**
 * Schemas of the in-app notifications endpoints. The worker's notifier writes the rows, with
 * the Indonesian title and body already rendered; the API lists them and marks them read.
 */
import { z } from 'zod';

const timestamp = z.iso.datetime();

export const notificationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type NotificationsQuery = z.output<typeof notificationsQuerySchema>;

export const markNotificationsReadSchema = z.strictObject({
  /** The notifications to mark read; every unread one when left out. */
  ids: z.array(z.uuid()).min(1).max(100).optional(),
});
export type MarkNotificationsReadInput = z.output<typeof markNotificationsReadSchema>;

const notificationViewSchema = z.object({
  id: z.uuid(),
  /** One of `NOTIFICATION_TEMPLATES`, e.g. `deal.delivered`. */
  template: z.string(),
  title: z.string(),
  body: z.string(),
  dealId: z.uuid().nullable(),
  /** The page of the deal on the web app, e.g. `/d/K7Q2M9XA`. */
  path: z.string().nullable(),
  createdAt: timestamp,
  readAt: timestamp.nullable(),
});

/** `GET /me/notifications`: newest first. */
export const notificationsResponseSchema = z.object({
  notifications: z.array(notificationViewSchema),
  unreadCount: z.number().int(),
});
export type NotificationsResponse = z.input<typeof notificationsResponseSchema>;

/** `POST /me/notifications/read`. */
export const markNotificationsReadResponseSchema = z.object({ unreadCount: z.number().int() });
export type MarkNotificationsReadResponse = z.input<typeof markNotificationsReadResponseSchema>;
