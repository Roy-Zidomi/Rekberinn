import { randomBytes, randomUUID } from 'node:crypto';

import { createDb, enqueueJob, type Db } from '@rekberin/db';
import type { NotifySendPayload } from '@rekberin/shared';
import { emailAad, emailHmac, encrypt } from '@rekberin/shared/crypto';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { JobRunner, PermanentJobError } from '../runner/runner.js';
import { insertUser } from '../testing/deals.js';
import { waitFor } from '../testing/wait.js';
import { Notifier, notifySendQueue, smtpMailer, type Mailer } from './notifier.js';

const db: Db = createDb({
  connectionString: inject('databaseUrl'),
  applicationName: 'rekberin-test',
});
const logger = pino({ level: 'silent' });
const WEB_ORIGIN = 'http://localhost:3000';
const encryptionKey = randomBytes(32);
const hmacKey = randomBytes(32);
const mailpit = inject('mailpitUrl');

let mailer: Mailer;
let notifier: Notifier;

beforeAll(() => {
  mailer = smtpMailer(inject('smtpUrl'), 'Rekberin <noreply@rekberin.test>');
  notifier = new Notifier(db, mailer, logger, { webOrigin: WEB_ORIGIN, encryptionKey });
});

afterAll(async () => {
  mailer.close();
  await db.destroy();
});

function randomWallet(): string {
  return `0x${randomBytes(20).toString('hex')}`;
}

/** A user with an email address made up for this run, verified unless asked otherwise. */
async function userWithEmail(verified = true): Promise<{ id: string; email: string }> {
  const email = `pembeli-${randomUUID()}@example.test`;
  const id = await insertUser(db, randomWallet());
  await db
    .updateTable('users')
    .set({
      email_enc: encrypt(encryptionKey, email, emailAad(id)),
      email_hmac: emailHmac(hmacKey, email),
      email_verified_at: verified ? new Date() : null,
    })
    .where('id', '=', id)
    .execute();
  return { id, email };
}

/** A deal awaiting payment between `sellerId` and `buyerId`. */
async function insertDeal(sellerId: string, buyerId: string) {
  const code = randomBytes(4).toString('hex').toUpperCase();
  return db
    .insertInto('deals')
    .values({
      public_code: code,
      seller_id: sellerId,
      buyer_id: buyerId,
      title: 'Sepatu lari bekas',
      description: 'Ukuran 42, dipakai tiga kali.',
      category: 'fashion',
      chain_id: 31_337,
      escrow_address: randomWallet(),
      token_address: randomWallet(),
      token_decimals: 2,
      amount: '35000000',
      deal_ref: randomBytes(32),
      onchain_deal_id: randomBytes(32),
      terms: '{}',
      terms_hash: randomBytes(32),
      ship_window_sec: 300,
      delivery_window_sec: 600,
      inspection_window_sec: 300,
      offer_expires_at: new Date(Date.now() + 3_600_000),
      seller_signature: randomBytes(65),
      status: 'awaiting_payment',
    })
    .returning(['id', 'public_code'])
    .executeTakeFirstOrThrow();
}

/** The user's notifications in the channel enum's order: in_app, then email. */
async function notificationsOf(userId: string) {
  return db
    .selectFrom('notifications')
    .selectAll()
    .where('user_id', '=', userId)
    .orderBy('channel')
    .execute();
}

interface MailpitSummary {
  ID: string;
  Subject: string;
}

async function mailTo(address: string): Promise<MailpitSummary[]> {
  const query = new URLSearchParams({ query: `to:"${address}"` });
  const response = await fetch(`${mailpit}/api/v1/search?${query.toString()}`);
  if (!response.ok) throw new Error(`Mailpit search failed with ${String(response.status)}`);
  const { messages } = (await response.json()) as { messages: MailpitSummary[] };
  return messages;
}

async function mailText(id: string): Promise<string> {
  const response = await fetch(`${mailpit}/api/v1/message/${id}`);
  const { Text } = (await response.json()) as { Text: string };
  return Text;
}

function funded(userId: string, dealId: string): NotifySendPayload {
  return { userId, template: 'deal.funded', dealId, params: {} };
}

describe('Notifier', () => {
  it('stores one in-app notification per job', async () => {
    const seller = await insertUser(db, randomWallet());
    const buyer = await insertUser(db, randomWallet());
    const deal = await insertDeal(seller, buyer);
    const jobId = randomUUID();

    expect(await notifier.notify(funded(seller, deal.id), jobId)).toEqual({
      inApp: 'created',
      email: 'skipped',
    });
    expect(await notifier.notify(funded(seller, deal.id), jobId)).toEqual({
      inApp: 'existing',
      email: 'skipped',
    });

    const rows = await notificationsOf(seller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      deal_id: deal.id,
      channel: 'in_app',
      template: 'deal.funded',
      status: 'sent',
      read_at: null,
      payload: {
        jobId,
        title: 'Pembayaran masuk rekber',
        body: expect.stringContaining('Rp350.000 untuk "Sepatu lari bekas"') as string,
        link: `${WEB_ORIGIN}/d/${deal.public_code}`,
        params: {},
      },
    });
    expect(rows[0]?.sent_at).toBeInstanceOf(Date);
  });

  it('emails a verified address through SMTP, once', async () => {
    const seller = await insertUser(db, randomWallet());
    const buyer = await userWithEmail();
    const deal = await insertDeal(seller, buyer.id);
    const jobId = randomUUID();

    expect(await notifier.notify(funded(buyer.id, deal.id), jobId)).toEqual({
      inApp: 'created',
      email: 'sent',
    });
    expect(await notifier.notify(funded(buyer.id, deal.id), jobId)).toEqual({
      inApp: 'existing',
      email: 'already_sent',
    });

    const messages = await waitFor(
      async () => {
        const found = await mailTo(buyer.email);
        return found.length > 0 && found;
      },
      { what: 'the email in Mailpit' },
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.Subject).toBe('Pembayaran tercatat | Rekberin');
    const text = await mailText(messages[0]?.ID ?? '');
    expect(text).toContain(
      'Pembayaran Rp350.000 untuk "Sepatu lari bekas" sudah dikunci di rekber.',
    );
    expect(text).toContain(`Buka transaksi: ${WEB_ORIGIN}/d/${deal.public_code}`);

    const rows = await notificationsOf(buyer.id);
    expect(rows.map((row) => [row.channel, row.status])).toEqual([
      ['in_app', 'sent'],
      ['email', 'sent'],
    ]);
    expect(JSON.stringify(rows)).not.toContain(buyer.email);
  });

  it('does not email an unverified address', async () => {
    const seller = await insertUser(db, randomWallet());
    const buyer = await userWithEmail(false);
    const deal = await insertDeal(seller, buyer.id);

    expect(await notifier.notify(funded(buyer.id, deal.id), randomUUID())).toEqual({
      inApp: 'created',
      email: 'skipped',
    });
    expect(await mailTo(buyer.email)).toEqual([]);
  });

  it('keeps the address out of a failed send, and sends on the retry', async () => {
    const seller = await insertUser(db, randomWallet());
    const buyer = await userWithEmail();
    const deal = await insertDeal(seller, buyer.id);
    const jobId = randomUUID();
    const failing: Mailer = {
      send: ({ to }) =>
        Promise.reject(
          Object.assign(new Error(`Recipient rejected: <${to}>`), {
            code: 'EENVELOPE',
            responseCode: 550,
          }),
        ),
      close: () => undefined,
    };
    const flaky = new Notifier(db, failing, logger, { webOrigin: WEB_ORIGIN, encryptionKey });

    const failure = await flaky.notify(funded(buyer.id, deal.id), jobId).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe('Email not sent: EENVELOPE, SMTP 550');
    expect((failure as Error).cause).toBeUndefined();
    expect((await notificationsOf(buyer.id)).map((row) => [row.channel, row.status])).toEqual([
      ['in_app', 'sent'],
      ['email', 'failed'],
    ]);

    expect(await notifier.notify(funded(buyer.id, deal.id), jobId)).toEqual({
      inApp: 'existing',
      email: 'sent',
    });
    expect((await notificationsOf(buyer.id)).map((row) => [row.channel, row.status])).toEqual([
      ['in_app', 'sent'],
      ['email', 'sent'],
    ]);
  });

  it('refuses jobs it can never send', async () => {
    const seller = await insertUser(db, randomWallet());
    const buyer = await insertUser(db, randomWallet());
    const deal = await insertDeal(seller, buyer);

    await expect(
      notifier.notify(
        { userId: buyer, template: 'deal.ruled', dealId: deal.id, params: {} },
        randomUUID(),
      ),
    ).rejects.toThrow(PermanentJobError);
    await expect(notifier.notify(funded(randomUUID(), deal.id), randomUUID())).rejects.toThrow(
      PermanentJobError,
    );
    const stranger = await insertUser(db, randomWallet());
    await expect(notifier.notify(funded(stranger, deal.id), randomUUID())).rejects.toThrow(
      'deal.funded needs a recipient who is a party to the deal',
    );
  });

  it('runs notify.send jobs from the jobs table', async () => {
    const seller = await insertUser(db, randomWallet());
    const buyer = await insertUser(db, randomWallet());
    const deal = await insertDeal(seller, buyer);
    const job = await enqueueJob(db, {
      queue: 'notify.send',
      payload: { ...funded(buyer, deal.id) },
      idempotencyKey: `notify.send:deal.funded:${deal.id}:${buyer}`,
    });
    const runner = new JobRunner(db, logger, {
      queues: [notifySendQueue(notifier)],
      pollIntervalMs: 100,
    });

    runner.start();
    try {
      await waitFor(
        async () => {
          const row = await db
            .selectFrom('jobs')
            .select('status')
            .where('id', '=', job.id)
            .executeTakeFirstOrThrow();
          return row.status === 'succeeded';
        },
        { what: 'the notify.send job to succeed' },
      );
    } finally {
      await runner.stop();
    }
    expect(await notificationsOf(buyer)).toMatchObject([
      { channel: 'in_app', payload: { jobId: job.id, title: 'Pembayaran tercatat' } },
    ]);
  });
});
