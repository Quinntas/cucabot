import { describe, expect, test } from "bun:test";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { dbError, isTransientDbError, MIGRATION_LOCK_KEY, migrationsFolder } from "../src/Db.ts";

describe("startup migrations", () => {
  test("reads all Drizzle migration folders including billing schema", () => {
    const migrations = readMigrationFiles({ migrationsFolder });
    expect(migrations.length).toBeGreaterThanOrEqual(4);
    const allSql = migrations.flatMap((entry) => entry.sql).join("\n");
    expect(allSql).toContain('CREATE TABLE "installation_billing"');
    expect(allSql).toContain('CREATE TABLE "billing_webhook_events"');
    expect(allSql).toContain('ALTER TABLE "cli_tokens" ADD COLUMN "kind"');
    expect(allSql).toContain(`"settings" #- '{defaults,reviews,onPush}'`);
    expect(allSql).toContain('ALTER TABLE "jobs" ADD COLUMN "started_at"');
  });

  test("uses a safe positive integer advisory lock key", () => {
    expect(Number.isSafeInteger(MIGRATION_LOCK_KEY)).toBe(true);
    expect(MIGRATION_LOCK_KEY).toBeGreaterThan(0);
  });

  test("detects transient Postgres connection errors through nested causes, codes, reasons, and AggregateError", () => {
    const root = new Error("connect ECONNREFUSED 10.0.1.92:5432");
    const wrapped = dbError(new Error("Failed query: select 1", { cause: root }));
    expect(isTransientDbError(wrapped)).toBe(true);
    expect(isTransientDbError(new Error("PgConnection: Failed to connect"))).toBe(true);
    expect(
      isTransientDbError(
        Object.assign(new Error("the database system is starting up"), { code: "57P03" }),
      ),
    ).toBe(true);
    expect(isTransientDbError({ reason: { code: "ECONNRESET" } })).toBe(true);
    expect(
      isTransientDbError(new AggregateError([new Error("connect ECONNREFUSED ::1:5432")], "")),
    ).toBe(true);
    expect(isTransientDbError(dbError(new Error('syntax error at or near "FROM"')))).toBe(false);
  });
});
