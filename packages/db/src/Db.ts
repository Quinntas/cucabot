import { AppConfig } from "@cucabot/config";
import { PgClient } from "@effect/sql-pg";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import { Context, Effect, Layer, Schema } from "effect";
import { fileURLToPath } from "node:url";

export type Database = PgDrizzle.EffectPgDatabase;

/** Stable Postgres advisory lock key serializing concurrent startup migrations across replicas. */
export const MIGRATION_LOCK_KEY = 6_102_948_172;

const clientsByDb = new WeakMap<Database, PgClient.PgClient>();

export class DbError extends Schema.TaggedError<DbError>()("DbError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class Db extends Context.Service<Db, Database>()("@cucabot/db/Db") {
  static readonly layer = Layer.effect(
    Db,
    Effect.gen(function* () {
      const pg = yield* PgClient.PgClient;
      const db = yield* PgDrizzle.makeWithDefaults();
      clientsByDb.set(db, pg);
      return db;
    }),
  ).pipe(
    Layer.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const config = yield* AppConfig;
          return PgClient.layer({ url: config.databaseUrl, applicationName: "cucabot" });
        }),
      ),
    ),
  );
}

/** Maps driver failures into the package-level `DbError`. */
export const dbError = (cause: unknown): DbError =>
  new DbError({
    message: cause instanceof Error ? cause.message : "Database query failed",
    cause,
  });

/** Runs a query built from the database handle and maps its failures to `DbError`. */
export const query = <A, E, R>(
  build: (db: Database) => Effect.Effect<A, E, R>,
): Effect.Effect<A, DbError, Db | R> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* build(db);
  }).pipe(Effect.mapError(dbError));

export const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

/**
 * Applies pending Drizzle migrations automatically on backend startup.
 * Acquires a Postgres session advisory lock on a dedicated reserved connection
 * so concurrent `server` and `worker` instances serialize cleanly without racing on DDL.
 */
export const runMigrations: Effect.Effect<void, DbError, Db> = Effect.scoped(
  Effect.gen(function* () {
    const db = yield* Db;
    const pg = clientsByDb.get(db);
    if (pg !== undefined) {
      const conn = yield* pg.reserve.pipe(Effect.mapError(dbError));
      yield* conn
        .executeRaw("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY])
        .pipe(Effect.mapError(dbError));
      yield* migrate(db, { migrationsFolder }).pipe(
        Effect.mapError(dbError),
        Effect.ensuring(
          conn
            .executeRaw("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY])
            .pipe(Effect.ignore),
        ),
      );
    } else {
      yield* migrate(db, { migrationsFolder }).pipe(Effect.mapError(dbError));
    }
    yield* Effect.logInfo("Database migrations applied");
  }),
);
