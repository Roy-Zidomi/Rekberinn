/**
 * Notifier: the `notify.send` queue. Every job becomes one in-app notification and, for a user
 * with a verified email, one email through SMTP (Mailpit locally). Both rows carry the job id, so
 * a retried job adds nothing twice. An email address is decrypted only to hand it to SMTP: it is
 * never logged or stored elsewhere (CLAUDE.md, rule 7).
 */
import { sql, type Db, type JsonObject } from '@rekberin/db';
import { notifySendPayloadSchema, type NotifySendPayload } from '@rekberin/shared';
import { decryptString, emailAad } from '@rekberin/shared/crypto';
import { createTransport } from 'nodemailer';
import type { Logger } from 'pino';

import { defineQueue, PermanentJobError, type RegisteredQueue } from '../runner/runner.js';
import {
  renderNotification,
  TemplateError,
  type PartyRole,
  type RenderedNotification,
} from './templates.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(message: EmailMessage): Promise<void>;
  close(): void;
}

/** Sends through the SMTP server at `smtpUrl`, e.g. smtp://localhost:1025 for Mailpit. */
export function smtpMailer(smtpUrl: string, from: string): Mailer {
  const transport = createTransport(smtpUrl);
  return {
    async send(message) {
      await transport.sendMail({ from, ...message });
    },
    close() {
      transport.close();
    },
  };
}

/**
 * SMTP errors can quote the recipient, so only their codes are kept, e.g.
 * "Email not sent: EENVELOPE, SMTP 550".
 */
export function smtpFailure(error: unknown): string {
  const parts: string[] = [];
  if (typeof error === 'object' && error !== null) {
    if ('code' in error && typeof error.code === 'string') parts.push(error.code);
    if ('responseCode' in error && typeof error.responseCode === 'number') {
      parts.push(`SMTP ${String(error.responseCode)}`);
    }
  }
  return `Email not sent: ${parts.length > 0 ? parts.join(', ') : 'unknown error'}`;
}

export interface NotifierOptions {
  /** WEB_ORIGIN: links in notifications point at its deal pages. */
  webOrigin: string;
  /** ENCRYPTION_KEY. Without it, or without a mailer, only in-app notifications are made. */
  encryptionKey?: Buffer;
}

export interface NotifyOutcome {
  inApp: 'created' | 'existing';
  email: 'sent' | 'already_sent' | 'skipped' | 'undecryptable';
}

export class Notifier {
  constructor(
    private readonly db: Db,
    private readonly mailer: Mailer | undefined,
    private readonly logger: Logger,
    private readonly options: NotifierOptions,
  ) {}

  async notify(payload: NotifySendPayload, jobId: string): Promise<NotifyOutcome> {
    const user = await this.db
      .selectFrom('users')
      .select(['id', 'email_enc', 'email_verified_at', 'deleted_at'])
      .where('id', '=', payload.userId)
      .executeTakeFirst();
    if (user?.deleted_at !== null) {
      throw new PermanentJobError('The recipient no longer exists');
    }

    let role: PartyRole | null = null;
    let deal: { title: string; amount: string; publicCode: string } | null = null;
    if (payload.dealId !== null) {
      const row = await this.db
        .selectFrom('deals')
        .select(['title', 'amount', 'public_code', 'seller_id', 'buyer_id'])
        .where('id', '=', payload.dealId)
        .executeTakeFirst();
      if (row === undefined) throw new PermanentJobError('The deal does not exist');
      deal = { title: row.title, amount: row.amount, publicCode: row.public_code };
      if (row.seller_id === user.id) role = 'seller';
      else if (row.buyer_id === user.id) role = 'buyer';
    }

    let rendered: RenderedNotification;
    try {
      rendered = renderNotification(payload.template, { role, deal, params: payload.params });
    } catch (error) {
      if (error instanceof TemplateError) throw new PermanentJobError(error.message);
      throw error;
    }
    const link =
      deal === null ? null : new URL(`/d/${deal.publicCode}`, this.options.webOrigin).toString();
    const content: JsonObject = { jobId, ...rendered, link, params: payload.params };

    const inApp = await this.saveInApp(payload, content, jobId);
    const email =
      user.email_enc !== null && user.email_verified_at !== null
        ? await this.email(payload, content, jobId, user.id, user.email_enc, rendered, link)
        : 'skipped';
    return { inApp, email };
  }

  private async saveInApp(
    payload: NotifySendPayload,
    content: JsonObject,
    jobId: string,
  ): Promise<NotifyOutcome['inApp']> {
    if ((await this.existing(payload.userId, 'in_app', jobId)) !== undefined) return 'existing';
    await this.db
      .insertInto('notifications')
      .values({
        user_id: payload.userId,
        deal_id: payload.dealId,
        channel: 'in_app',
        template: payload.template,
        payload: content,
        status: 'sent',
        sent_at: sql<Date>`now()`,
      })
      .execute();
    return 'created';
  }

  private async email(
    payload: NotifySendPayload,
    content: JsonObject,
    jobId: string,
    userId: string,
    emailEnc: Buffer,
    rendered: RenderedNotification,
    link: string | null,
  ): Promise<NotifyOutcome['email']> {
    const { mailer } = this;
    const key = this.options.encryptionKey;
    if (mailer === undefined || key === undefined) return 'skipped';

    const existing = await this.existing(userId, 'email', jobId);
    if (existing?.status === 'sent') return 'already_sent';
    const id =
      existing?.id ??
      (
        await this.db
          .insertInto('notifications')
          .values({
            user_id: userId,
            deal_id: payload.dealId,
            channel: 'email',
            template: payload.template,
            payload: content,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;

    let to: string;
    try {
      to = decryptString(key, emailEnc, emailAad(userId));
    } catch {
      await this.setStatus(id, 'failed');
      this.logger.error({ notificationId: id }, 'email of the user could not be decrypted');
      return 'undecryptable';
    }

    const footer =
      'Rekberin berjalan di testnet dengan mIDR, token uji tanpa nilai uang. Email ini dikirim otomatis; tidak perlu dibalas.';
    const text = [
      rendered.body,
      ...(link === null ? [] : [`Buka transaksi: ${link}`]),
      '--',
      footer,
    ].join('\n\n');
    try {
      await mailer.send({ to, subject: `${rendered.title} | Rekberin`, text });
    } catch (error) {
      await this.setStatus(id, 'failed');
      // eslint-disable-next-line preserve-caught-error -- the cause can quote the address (rule 7)
      throw new Error(smtpFailure(error));
    }
    await this.setStatus(id, 'sent');
    return 'sent';
  }

  private async existing(userId: string, channel: 'in_app' | 'email', jobId: string) {
    return this.db
      .selectFrom('notifications')
      .select(['id', 'status'])
      .where('user_id', '=', userId)
      .where('channel', '=', channel)
      .where(sql<boolean>`payload->>'jobId' = ${jobId}`)
      .executeTakeFirst();
  }

  private async setStatus(id: string, status: 'sent' | 'failed'): Promise<void> {
    await this.db
      .updateTable('notifications')
      .set({ status, sent_at: status === 'sent' ? sql<Date>`now()` : null })
      .where('id', '=', id)
      .execute();
  }
}

/** The `notify.send` queue. A failed email retries the job; the in-app row is kept. */
export function notifySendQueue(notifier: Notifier): RegisteredQueue {
  return defineQueue({
    queue: 'notify.send',
    schema: notifySendPayloadSchema,
    concurrency: 4,
    handle: async (payload, context) => {
      const outcome = await notifier.notify(payload, context.id);
      context.logger.info({ template: payload.template, ...outcome }, 'notification sent');
    },
  });
}
