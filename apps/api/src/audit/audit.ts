import type { Db, JsonObject } from '@rekberin/db';

/** The `audit_logs.actor_kind` values the API writes; the worker and Wasit use the others. */
export type AuditActorKind = 'user' | 'admin' | 'panelist' | 'system';

export interface AuditEntry {
  actorUserId: string | null;
  actorKind: AuditActorKind;
  /** `domain.action`, e.g. `auth.login` or `deal.offer_signed`. */
  action: string;
  entityType: string;
  entityId: string;
  /** Identifiers and outcomes only: never secrets, tracking numbers, emails or phone numbers. */
  data?: JsonObject;
  ip?: string | null;
}

/**
 * Appends an entry to `audit_logs`, which a trigger keeps append-only. Pass the transaction of the
 * change being audited, so the entry exists exactly when the change does.
 */
export async function recordAudit(db: Db, entry: AuditEntry): Promise<void> {
  await db
    .insertInto('audit_logs')
    .values({
      actor_user_id: entry.actorUserId,
      actor_kind: entry.actorKind,
      action: entry.action,
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      data: entry.data ?? {},
      ip: entry.ip ?? null,
    })
    .execute();
}
