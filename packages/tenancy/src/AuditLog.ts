import { auditLog, Db, dbError, type DbError } from "@cucabot/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

export interface AuditActor {
  readonly userId: string;
  readonly name: string;
}

export interface AuditEntryInput {
  readonly installationId: number;
  readonly repoId?: number | null | undefined;
  readonly actor: AuditActor;
  /** Dotted verb, e.g. `settings.update`, `secret.delete`, `repository.enable`. */
  readonly action: string;
  readonly target?: string | undefined;
  /** Non-secret context only: names and flags, never secret values or keys. */
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface AuditEntry {
  readonly id: string;
  readonly repoId: number | null;
  readonly actorId: string | null;
  readonly actorName: string;
  readonly action: string;
  readonly target: string | null;
  readonly details: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
}

export const AUDIT_PAGE_MAX = 200;

/** Where the previous page ended: the last entry's time (to the millisecond) and id. */
export interface AuditCursor {
  readonly createdAt: Date;
  readonly id: string;
}

/** Pure: an opaque `before` value for the next page. */
export const encodeAuditCursor = (entry: AuditCursor): string =>
  `${entry.createdAt.toISOString()}~${entry.id}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pure: parses `encodeAuditCursor` output; undefined when it isn't one. */
export const decodeAuditCursor = (value: string): AuditCursor | undefined => {
  const [iso, id] = value.split("~");
  if (iso === undefined || id === undefined || !UUID.test(id)) {
    return undefined;
  }
  const createdAt = new Date(iso);
  return Number.isNaN(createdAt.getTime()) ? undefined : { createdAt, id };
};

/** Records who changed what in an installation, for admins and compliance reviews. */
export class AuditLog extends Context.Service<
  AuditLog,
  {
    record(entry: AuditEntryInput): Effect.Effect<void, DbError>;
    list(
      installationId: number,
      options?: { readonly limit?: number; readonly before?: AuditCursor },
    ): Effect.Effect<ReadonlyArray<AuditEntry>, DbError>;
  }
>()("@cucabot/tenancy/AuditLog") {
  static readonly layer = Layer.effect(
    AuditLog,
    Effect.gen(function* () {
      const db = yield* Db;

      const record = (entry: AuditEntryInput) =>
        db
          .insert(auditLog)
          .values({
            installationId: entry.installationId,
            repoId: entry.repoId ?? null,
            actorId: entry.actor.userId,
            actorName: entry.actor.name,
            action: entry.action,
            target: entry.target ?? null,
            details: entry.details ?? {},
          })
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const createdAtMillis = sql`date_trunc('milliseconds', ${auditLog.createdAt})`;

      const list = (
        installationId: number,
        options?: { readonly limit?: number; readonly before?: AuditCursor },
      ) =>
        db
          .select({
            id: auditLog.id,
            repoId: auditLog.repoId,
            actorId: auditLog.actorId,
            actorName: auditLog.actorName,
            action: auditLog.action,
            target: auditLog.target,
            details: auditLog.details,
            createdAt: auditLog.createdAt,
          })
          .from(auditLog)
          .where(
            options?.before === undefined
              ? eq(auditLog.installationId, installationId)
              : and(
                  eq(auditLog.installationId, installationId),
                  // Keyset on (time to the millisecond, id): JS dates drop Postgres's
                  // microseconds, so a plain `created_at <` could skip entries.
                  sql`(${createdAtMillis}, ${auditLog.id}) < (${options.before.createdAt.toISOString()}::timestamptz, ${options.before.id}::uuid)`,
                ),
          )
          .orderBy(desc(createdAtMillis), desc(auditLog.id))
          .limit(Math.min(AUDIT_PAGE_MAX, Math.max(1, options?.limit ?? 100)))
          .pipe(Effect.mapError(dbError));

      return { record, list };
    }),
  );
}
