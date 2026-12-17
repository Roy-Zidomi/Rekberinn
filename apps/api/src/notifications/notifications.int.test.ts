import { randomUUID } from 'node:crypto';

import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Db } from '@rekberin/db';
import request from 'supertest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DB } from '../db/db.module.js';
import type { PartyDealView } from '../deals/deals.schemas.js';
import { createTestApp, testEnv } from '../testing/app.js';
import { client, errorCode } from '../testing/http.js';
import { signIn, type TestSession } from '../testing/siwe.js';

import type {
  MarkNotificationsReadResponse,
  NotificationsResponse,
} from './notifications.schemas.js';

/**
 * `GET /me/notifications` and `POST /me/notifications/read`: the in-app notifications the
 * worker's notifier writes, such as "Paket sudah sampai" and "Dana cair".
 */
describe('notifications', () => {
  let app: NestExpressApplication;
  let db: Db;

  beforeAll(async () => {
    app = await createTestApp(testEnv(inject('apiEnv')));
    db = app.get<Db>(DB);
  });

  afterAll(async () => {
    await app.close();
  });

  async function session(): Promise<TestSession> {
    return signIn(app, privateKeyToAccount(generatePrivateKey()));
  }

  /** A row as the notifier writes it for one channel. */
  async function notify(
    userId: string,
    template: string,
    title: string,
    options: { dealId?: string; channel?: 'in_app' | 'email'; createdAt?: Date } = {},
  ): Promise<string> {
    const row = await db
      .insertInto('notifications')
      .values({
        user_id: userId,
        deal_id: options.dealId ?? null,
        channel: options.channel ?? 'in_app',
        template,
        // The API builds the link from the deal, so the notifier's own copy is left out here.
        payload: { jobId: randomUUID(), title, body: `${title}.`, params: {} },
        status: 'sent',
        sent_at: new Date(),
        ...(options.createdAt === undefined ? {} : { created_at: options.createdAt }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  it('lists the in-app notifications of the signed-in user, newest first', async () => {
    const buyer = await session();
    const seller = await session();
    const deal = (
      await client(app, seller)
        .post('/deals')
        .send({
          title: 'Sepatu lari',
          description: 'Ukuran 42, dipakai dua kali.',
          category: 'fashion',
          amount: '75000000',
        })
        .expect(201)
    ).body as PartyDealView;

    const delivered = await notify(buyer.user.id, 'deal.delivered', 'Paket sudah sampai', {
      dealId: deal.id,
      createdAt: new Date('2026-12-17T03:00:00Z'),
    });
    const funded = await notify(buyer.user.id, 'deal.funded', 'Pembayaran tercatat', {
      dealId: deal.id,
      createdAt: new Date('2026-12-16T03:00:00Z'),
    });
    // Neither the email copy nor another user's notification is listed.
    await notify(buyer.user.id, 'deal.delivered', 'Paket sudah sampai', { channel: 'email' });
    await notify(seller.user.id, 'deal.delivered', 'Paket sudah sampai', { dealId: deal.id });

    const listed = (await client(app, buyer).get('/me/notifications').expect(200))
      .body as NotificationsResponse;
    expect(listed).toEqual({
      notifications: [
        {
          id: delivered,
          template: 'deal.delivered',
          title: 'Paket sudah sampai',
          body: 'Paket sudah sampai.',
          dealId: deal.id,
          path: `/d/${deal.publicCode}`,
          createdAt: '2026-12-17T03:00:00.000Z',
          readAt: null,
        },
        {
          id: funded,
          template: 'deal.funded',
          title: 'Pembayaran tercatat',
          body: 'Pembayaran tercatat.',
          dealId: deal.id,
          path: `/d/${deal.publicCode}`,
          createdAt: '2026-12-16T03:00:00.000Z',
          readAt: null,
        },
      ],
      unreadCount: 2,
    });
    const first = (await client(app, buyer).get('/me/notifications?limit=1').expect(200))
      .body as NotificationsResponse;
    expect(first.notifications.map((notification) => notification.id)).toEqual([delivered]);
    expect(first.unreadCount).toBe(2);
  });

  it('marks notifications read, one by one or all at once, for their owner only', async () => {
    const user = await session();
    const other = await session();
    const a = await notify(user.user.id, 'deal.shipped', 'Barang sudah dikirim');
    const b = await notify(user.user.id, 'deal.released', 'Dana cair');
    const theirs = await notify(other.user.id, 'deal.released', 'Dana cair');

    const one = (
      await client(app, user)
        .post('/me/notifications/read')
        .send({ ids: [a, theirs] })
        .expect(200)
    ).body as MarkNotificationsReadResponse;
    expect(one).toEqual({ unreadCount: 1 });
    const listed = (await client(app, user).get('/me/notifications').expect(200))
      .body as NotificationsResponse;
    expect(listed.notifications.find((notification) => notification.id === a)?.readAt).toEqual(
      expect.any(String),
    );
    expect(listed.notifications.find((notification) => notification.id === b)?.readAt).toBeNull();
    // Another user's notification stays unread.
    const theirList = (await client(app, other).get('/me/notifications').expect(200))
      .body as NotificationsResponse;
    expect(theirList.unreadCount).toBe(1);

    const all = (await client(app, user).post('/me/notifications/read').send({}).expect(200))
      .body as MarkNotificationsReadResponse;
    expect(all).toEqual({ unreadCount: 0 });
  });

  it('needs a session, and well-formed ids', async () => {
    const anonymous = await request(app.getHttpServer()).get('/me/notifications').expect(401);
    expect(errorCode(anonymous)).toBe('UNAUTHENTICATED');
    const user = await session();
    const bad = await client(app, user)
      .post('/me/notifications/read')
      .send({ ids: ['not-a-uuid'] })
      .expect(400);
    expect(errorCode(bad)).toBe('VALIDATION_FAILED');
    await client(app, user).get('/me/notifications?limit=500').expect(400);
  });
});
