import { AppConfig } from "@cucabot/config";
import { PgClient } from "@effect/sql-pg";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import { Context, Effect, Layer, Schema } from "effect";
import { fileURLToPath } from "node:url";

export type Database = PgDrizzle.EffectPgDatabase;

export class DbError extends Schema.TaggedError<DbError>()("DbError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

export class Db extends Context.Service<Db, Database>()("@cucabot/db/Db") {
  static readonly layer = Layer.effect(Db, PgDrizzle.makeWithDefaults()).pipe(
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

export const runMigrations = Effect.gen(function* () {
  const db = yield* Db;
  yield* migrate(db, { migrationsFolder }).pipe(Effect.mapError(dbError));
  yield* Effect.logInfo("Database migrations applied");
});
