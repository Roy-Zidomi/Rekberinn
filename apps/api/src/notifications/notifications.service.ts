import { Inject, Injectable } from '@nestjs/common';
import { sql, type Db } from '@rekberin/db';
import { z } from 'zod';

import type { AuthContext } from '../auth/auth.types.js';
import { DB } from '../db/db.module.js';

import type {
  MarkNotificationsReadInput,
  MarkNotificationsReadResponse,
  NotificationsQuery,
  NotificationsResponse,
} from './notifications.schemas.js';

/** What the notifier stores in `notifications.payload`; read defensively, it is JSON. */
const contentSchema = z.object({ title: z.string(), body: z.string() });

/** The in-app notifications of the signed-in user (docs/04, `notifications`). */
@Injectable()
export class NotificationsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async list(auth: AuthContext, query: NotificationsQuery): Promise<NotificationsResponse> {
    const rows = await this.db
      .selectFrom('notifications')
      .leftJoin('deals', 'deals.id', 'notifications.deal_id')
      .select([
        'notifications.id',
        'notifications.template',
        'notifications.payload',
        'notifications.deal_id',
        'notifications.created_at',
        'notifications.read_at',
        'deals.public_code',
      ])
      .where('notifications.user_id', '=', auth.userId)
      .where('notifications.channel', '=', 'in_app')
      .orderBy('notifications.created_at', 'desc')
      .orderBy('notifications.id', 'desc')
      .limit(query.limit)
      .execute();
    return {
      notifications: rows.map((row) => {
        const content = contentSchema.safeParse(row.payload);
        return {
          id: row.id,
          template: row.template,
          title: content.success ? content.data.title : 'Pemberitahuan',
          body: content.success ? content.data.body : '',
          dealId: row.deal_id,
          path: row.public_code === null ? null : `/d/${row.public_code}`,
          createdAt: row.created_at.toISOString(),
          readAt: row.read_at?.toISOString() ?? null,
        };
      }),
      unreadCount: await this.unreadCount(auth.userId),
    };
  }

  /** Marks the user's own notifications read; ids of anyone else's change nothing. */
  async markRead(
    auth: AuthContext,
    input: MarkNotificationsReadInput,
  ): Promise<MarkNotificationsReadResponse> {
    let update = this.db
      .updateTable('notifications')
      .set({ read_at: sql<Date>`now()` })
      .where('user_id', '=', auth.userId)
      .where('channel', '=', 'in_app')
      .where('read_at', 'is', null);
    if (input.ids !== undefined) update = update.where('id', 'in', input.ids);
    await update.execute();
    return { unreadCount: await this.unreadCount(auth.userId) };
  }

  private async unreadCount(userId: string): Promise<number> {
    const { count } = await this.db
      .selectFrom('notifications')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('user_id', '=', userId)
      .where('channel', '=', 'in_app')
      .where('read_at', 'is', null)
      .executeTakeFirstOrThrow();
    return Number(count);
  }
}
