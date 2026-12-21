import { describe, expect, test } from "bun:test";
import { AppConfig, type AppConfigShape } from "@cucabot/config";
import {
  agentRuns,
  Db,
  findings,
  installationBilling,
  installationMembers,
  installations,
  pullRequests,
  repositories,
  runMigrations,
  session,
  user,
} from "@cucabot/db";
import { Effect, Layer, Option, Redacted } from "effect";
import { tmpdir } from "node:os";
import { CompanyMetrics } from "../src/index.ts";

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

const DAY = 24 * 60 * 60 * 1000;

const usage = (cost: number) => ({
  usage: { estimatedCostUsd: cost, inputTokens: 1000, outputTokens: 100 },
});

describe.skipIf(databaseUrl === undefined)("CompanyMetrics (Postgres)", () => {
  test("counts users, installations, activity and spend across installations", async () => {
    const id = Math.floor(Math.random() * 1_000_000_000);
    const layer = CompanyMetrics.layer.pipe(
      Layer.provideMerge(Db.layer),
      Layer.provide(AppConfig.layerFrom(config(databaseUrl ?? ""))),
    );
    const [before, after] = await Effect.runPromise(
      Effect.gen(function* () {
        yield* runMigrations;
        const metrics = yield* CompanyMetrics;
        const db = yield* Db;
        const first = yield* metrics.snapshot();
        const now = Date.now();
        const userId = `company-user-${id}`;
        const oldUserId = `company-old-user-${id}`;

        yield* db.insert(user).values([
          { id: userId, name: "Ada", email: `${userId}@example.com` },
          {
            id: oldUserId,
            name: "Grace",
            email: `${oldUserId}@example.com`,
            createdAt: new Date(now - 45 * DAY),
          },
        ]);
        yield* db.insert(session).values({
          id: `session-${id}`,
          token: `token-${id}`,
          userId,
          expiresAt: new Date(now + DAY),
        });
        yield* db.insert(installations).values({
          id,
          accountId: id,
          accountLogin: `company-${id}`,
          accountType: "Organization",
        });
        yield* db.insert(installationMembers).values({ installationId: id, userId });
        yield* db.insert(installationBilling).values({
          installationId: id,
          plan: "pro",
          status: "active",
          billingInterval: "month",
        });
        yield* db.insert(repositories).values({
          id,
          installationId: id,
          owner: `company-${id}`,
          name: "app",
          enabled: true,
        });
        yield* db.insert(pullRequests).values({
          repoId: id,
          number: 1,
          installationId: id,
          title: "Add metrics",
          author: "ada",
          headSha: "abc",
          headRef: "feature",
          baseRef: "main",
          openedAt: new Date(now - DAY),
          firstReviewAt: new Date(now - DAY),
        });
        yield* db.insert(findings).values([
          {
            repoId: id,
            prNumber: 1,
            fingerprint: "a",
            path: "a.ts",
            severity: "high",
            category: "bug",
            confidence: 0.9,
            title: "Bug",
            body: "",
            status: "fixed",
            reviewSha: "abc",
          },
          {
            repoId: id,
            prNumber: 1,
            fingerprint: "b",
            path: "b.ts",
            severity: "low",
            category: "style",
            confidence: 0.6,
            title: "Style",
            body: "",
            status: "dismissed",
            reviewSha: "abc",
          },
        ]);
        yield* db.insert(agentRuns).values([
          ...Array.from({ length: 30 }, () => ({
            installationId: id,
            kind: "review" as const,
            status: "succeeded" as const,
            details: usage(0.5),
            durationMillis: 2000,
          })),
          {
            installationId: id,
            kind: "summary",
            status: "failed",
            details: usage(0.25),
          },
          {
            installationId: id,
            kind: "review",
            status: "succeeded",
            details: usage(1),
            createdAt: new Date(now - 40 * DAY),
          },
        ]);
        return [first, yield* metrics.snapshot()] as const;
      }).pipe(Effect.provide(layer)),
    );

    expect(after.users.total - before.users.total).toBe(2);
    expect(after.users.new30d - before.users.new30d).toBe(1);
    expect(after.users.newPrev30d - before.users.newPrev30d).toBe(1);
    expect(after.users.active30d - before.users.active30d).toBe(1);
    expect(after.installations.total - before.installations.total).toBe(1);
    expect(after.installations.organizations - before.installations.organizations).toBe(1);
    expect(after.installations.active30d - before.installations.active30d).toBe(1);
    expect(after.installations.activePrev30d - before.installations.activePrev30d).toBe(1);
    expect(after.installations.members - before.installations.members).toBe(1);
    expect(after.installations.enabledRepositories - before.installations.enabledRepositories).toBe(
      1,
    );
    expect(after.usage.reviews30d - before.usage.reviews30d).toBe(30);
    expect(after.usage.reviewsPrev30d - before.usage.reviewsPrev30d).toBe(1);
    expect(after.usage.agentRuns30d - before.usage.agentRuns30d).toBe(31);
    expect(after.usage.failedRuns30d - before.usage.failedRuns30d).toBe(1);
    expect(after.usage.findings30d - before.usage.findings30d).toBe(2);
    expect(after.usage.findingsActedOn30d - before.usage.findingsActedOn30d).toBe(1);
    expect(after.usage.pullRequestsReviewed30d - before.usage.pullRequestsReviewed30d).toBe(1);
    expect(after.usage.llmCost30dUsd - before.usage.llmCost30dUsd).toBeCloseTo(15.25, 4);
    expect(after.usage.llmCostPrev30dUsd - before.usage.llmCostPrev30dUsd).toBeCloseTo(1, 4);
    expect(after.usage.inputTokens30d - before.usage.inputTokens30d).toBe(31_000);

    expect(after.weekly).toHaveLength(12);
    const thisWeek = after.weekly.at(-1);
    const thisWeekBefore = before.weekly.at(-1);
    expect((thisWeek?.reviews ?? 0) - (thisWeekBefore?.reviews ?? 0)).toBe(30);
    expect((thisWeek?.newUsers ?? 0) - (thisWeekBefore?.newUsers ?? 0)).toBe(1);
    expect(after.weekly.at(-1)?.totalUsers).toBe(after.users.total);
    expect(after.weekly.at(-1)?.totalInstallations).toBe(after.installations.total);

    const top = after.topInstallations.find((row) => row.installationId === id);
    expect(top).toMatchObject({
      accountLogin: `company-${id}`,
      plan: "pro",
      reviews30d: 30,
      agentRuns30d: 31,
    });
    expect(top?.llmCost30dUsd).toBeCloseTo(15.25, 4);
    expect(top?.lastActiveAt).not.toBeNull();
  });
});
