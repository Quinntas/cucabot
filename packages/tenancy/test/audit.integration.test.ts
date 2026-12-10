import { describe, expect, test } from "bun:test";
import { AppConfig, type AppConfigShape } from "@cucabot/config";
import { Db, installations, repositories, runMigrations, user } from "@cucabot/db";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, Redacted } from "effect";
import { tmpdir } from "node:os";
import { AuditLog, decodeAuditCursor, encodeAuditCursor } from "../src/index.ts";

const databaseUrl = process.env["TEST_DATABASE_URL"];

const config = (url: string): AppConfigShape => ({
  role: "all",
  port: 0,
  publicUrl: "http://localhost",
  trustedOrigins: [],
  databaseUrl: Redacted.make(url),
  authSecret: Redacted.make("test"),
  encryptionKey: Redacted.make("test"),
  cacheDir: tmpdir(),
  github: {
    appId: "1",
    appSlug: "cucabot",
    privateKey: Redacted.make(""),
    webhookSecret: Redacted.make(""),
    clientId: "",
    clientSecret: Redacted.make(""),
    apiUrl: "https://api.github.com",
  },
  google: Option.none(),
  fallbackModel: Option.none(),
  worker: { concurrency: 1, pollIntervalMillis: 1000 },
});

describe.skipIf(databaseUrl === undefined)("AuditLog (Postgres)", () => {
  test("records entries and pages through them newest first", async () => {
    const installationId = Math.floor(Math.random() * 1_000_000_000);
    const userId = `audit-user-${installationId}`;
    const layer = AuditLog.layer.pipe(
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const db = yield* Db;
        yield* db.insert(installations).values({
          id: installationId,
          accountId: installationId,
          accountLogin: "acme",
          accountType: "Organization",
        });
        yield* db.insert(repositories).values({
          id: installationId,
          installationId,
          owner: "acme",
          name: "app",
        });
        yield* db.insert(user).values({ id: userId, name: "Ada", email: `${userId}@example.com` });
        const audit = yield* AuditLog;
        const actor = { userId, name: "Ada" };
        for (const action of ["secret.set", "settings.update", "repository.enable"]) {
          yield* audit.record({
            installationId,
            repoId: action === "repository.enable" ? installationId : null,
            actor,
            action,
            target: "acme/app",
            details: { changed: ["reviews.sensitivity"] },
          });
        }
        const firstPage = yield* audit.list(installationId, { limit: 2 });
        const last = firstPage.at(-1);
        const cursor = last === undefined ? undefined : decodeAuditCursor(encodeAuditCursor(last));
        const secondPage =
          cursor === undefined ? [] : yield* audit.list(installationId, { before: cursor });
        const otherInstallation = yield* audit.list(installationId + 1);
        const [repository] = yield* db
          .select({ unsupported: repositories.unsupportedLanguages })
          .from(repositories)
          .where(eq(repositories.id, installationId));
        yield* db.delete(installations).where(eq(installations.id, installationId));
        yield* db.delete(user).where(eq(user.id, userId));
        return { firstPage, secondPage, otherInstallation, repository };
      }).pipe(Effect.provide(layer)),
    );

    // Entries can share a millisecond, so check the pages cover every entry exactly once.
    const pages = [...outcome.firstPage, ...outcome.secondPage];
    expect(outcome.firstPage).toHaveLength(2);
    expect(pages.map((entry) => entry.action).toSorted()).toEqual([
      "repository.enable",
      "secret.set",
      "settings.update",
    ]);
    expect(new Set(pages.map((entry) => entry.id)).size).toBe(3);
    const times = pages.map((entry) => entry.createdAt.getTime());
    expect(times).toEqual(times.toSorted((left, right) => right - left));
    const enable = pages.find((entry) => entry.action === "repository.enable");
    expect(enable?.repoId).toBeNumber();
    expect(enable?.actorId).toStartWith("audit-user-");
    expect(enable).toMatchObject({
      actorName: "Ada",
      target: "acme/app",
      details: { changed: ["reviews.sensitivity"] },
    });
    expect(outcome.otherInstallation).toEqual([]);
    expect(outcome.repository?.unsupported).toEqual([]);
  });
});
