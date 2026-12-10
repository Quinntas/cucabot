import { auditLog, Db, dbError, type DbError } from "@cucabot/db";
import { and, desc, eq, lt } from "drizzle-orm";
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

/** Records who changed what in an installation, for admins and compliance reviews. */
export class AuditLog extends Context.Service<
  AuditLog,
  {
    record(entry: AuditEntryInput): Effect.Effect<void, DbError>;
    list(
      installationId: number,
      options?: { readonly limit?: number; readonly before?: Date },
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

      const list = (
        installationId: number,
        options?: { readonly limit?: number; readonly before?: Date },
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
                  lt(auditLog.createdAt, options.before),
                ),
          )
          .orderBy(desc(auditLog.createdAt))
          .limit(Math.min(AUDIT_PAGE_MAX, Math.max(1, options?.limit ?? 100)))
          .pipe(Effect.mapError(dbError));

      return { record, list };
    }),
  );
}
