import { describe, expect, test } from "bun:test";
import { AppConfig, type AppConfigShape } from "@cucabot/config";
import { Db, installations, repositories, runMigrations, user } from "@cucabot/db";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, Redacted } from "effect";
import { tmpdir } from "node:os";
import { AuditLog } from "../src/index.ts";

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
          yield* Effect.sleep("5 millis");
        }
        const firstPage = yield* audit.list(installationId, { limit: 2 });
        const last = firstPage.at(-1);
        const secondPage =
          last === undefined ? [] : yield* audit.list(installationId, { before: last.createdAt });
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

    expect(outcome.firstPage.map((entry) => entry.action)).toEqual([
      "repository.enable",
      "settings.update",
    ]);
    expect(outcome.firstPage[0]?.repoId).toBeNumber();
    expect(outcome.firstPage[0]?.actorId).toStartWith("audit-user-");
    expect(outcome.firstPage[0]).toMatchObject({
      actorName: "Ada",
      target: "acme/app",
      details: { changed: ["reviews.sensitivity"] },
    });
    expect(outcome.secondPage.map((entry) => entry.action)).toEqual(["secret.set"]);
    expect(outcome.otherInstallation).toEqual([]);
    expect(outcome.repository?.unsupported).toEqual([]);
  });
});
