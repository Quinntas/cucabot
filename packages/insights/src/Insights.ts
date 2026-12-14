import {
  agentRuns,
  type AgentRunKind,
  Db,
  dbError,
  type DbError,
  findings,
  memories,
  pullRequests,
  repositories,
} from "@cucabot/db";
import { and, desc, eq, gte, isNull, or, sql } from "drizzle-orm";
import { Clock, Context, Effect, Layer } from "effect";
import { type Impact, impact } from "./impact.ts";
import { monthStart, type Overview, overview } from "./metrics.ts";

const DAY = 24 * 60 * 60 * 1000;

export interface RunRecord {
  readonly id: string;
  readonly kind: string;
  readonly status: string;
  readonly repoId: number | null;
  readonly prNumber: number | null;
  readonly model: string | null;
  readonly summary: string | null;
  readonly durationMillis: number;
  readonly createdAt: Date;
}

export class Insights extends Context.Service<
  Insights,
  {
    overview(
      installationId: number,
      sinceDays: number,
      repoId?: number,
    ): Effect.Effect<Overview, DbError>;
    recentRuns(
      installationId: number,
      kind: AgentRunKind | undefined,
      limit: number,
      repoId?: number,
    ): Effect.Effect<ReadonlyArray<RunRecord>, DbError>;
    /** Whether findings were fixed, per severity and category, with rule analytics. */
    impact(
      installationId: number,
      sinceDays: number,
      repoId?: number,
    ): Effect.Effect<Impact, DbError>;
    /** Estimated LLM spend (USD) this UTC calendar month, across every repository. */
    monthlySpend(installationId: number): Effect.Effect<number, DbError>;
  }
>()("@cucabot/insights/Insights") {
  static readonly layer = Layer.effect(
    Insights,
    Effect.gen(function* () {
      const db = yield* Db;

      const load = Effect.fn("Insights.overview")(function* (
        installationId: number,
        sinceDays: number,
        repoId?: number,
      ) {
        const since = new Date((yield* Clock.currentTimeMillis) - sinceDays * DAY);
        const pulls = yield* db
          .select({
            number: pullRequests.number,
            repoId: pullRequests.repoId,
            author: pullRequests.author,
            state: pullRequests.state,
            openedAt: pullRequests.openedAt,
            firstReviewAt: pullRequests.firstReviewAt,
            mergedAt: pullRequests.mergedAt,
          })
          .from(pullRequests)
          .where(
            repoId === undefined
              ? and(
                  eq(pullRequests.installationId, installationId),
                  gte(pullRequests.openedAt, since),
                )
              : and(
                  eq(pullRequests.installationId, installationId),
                  eq(pullRequests.repoId, repoId),
                  gte(pullRequests.openedAt, since),
                ),
          );
        const findingRows = yield* db
          .select({
            severity: findings.severity,
            category: findings.category,
            status: findings.status,
            createdAt: findings.createdAt,
          })
          .from(findings)
          .innerJoin(repositories, eq(repositories.id, findings.repoId))
          .where(
            repoId === undefined
              ? and(eq(repositories.installationId, installationId), gte(findings.createdAt, since))
              : and(
                  eq(repositories.installationId, installationId),
                  eq(findings.repoId, repoId),
                  gte(findings.createdAt, since),
                ),
          );
        const runs = yield* db
          .select({
            kind: agentRuns.kind,
            status: agentRuns.status,
            model: agentRuns.model,
            durationMillis: agentRuns.durationMillis,
            usage: sql<unknown>`${agentRuns.details} -> 'usage'`,
            createdAt: agentRuns.createdAt,
          })
          .from(agentRuns)
          .where(
            repoId === undefined
              ? and(eq(agentRuns.installationId, installationId), gte(agentRuns.createdAt, since))
              : and(
                  eq(agentRuns.installationId, installationId),
                  eq(agentRuns.repoId, repoId),
                  gte(agentRuns.createdAt, since),
                ),
          );
        return overview(sinceDays, pulls, findingRows, runs);
      }, Effect.mapError(dbError));

      const recentRuns = (
        installationId: number,
        kind: AgentRunKind | undefined,
        limit: number,
        repoId?: number,
      ) => {
        const filters = [
          eq(agentRuns.installationId, installationId),
          ...(kind === undefined ? [] : [eq(agentRuns.kind, kind)]),
          ...(repoId === undefined ? [] : [eq(agentRuns.repoId, repoId)]),
        ];
        return db
          .select({
            id: agentRuns.id,
            kind: agentRuns.kind,
            status: agentRuns.status,
            repoId: agentRuns.repoId,
            prNumber: agentRuns.prNumber,
            model: agentRuns.model,
            summary: agentRuns.summary,
            durationMillis: agentRuns.durationMillis,
            createdAt: agentRuns.createdAt,
          })
          .from(agentRuns)
          .where(and(...filters))
          .orderBy(desc(agentRuns.createdAt))
          .limit(limit)
          .pipe(Effect.mapError(dbError));
      };

      const monthlySpend = (installationId: number) =>
        Effect.gen(function* () {
          const since = monthStart(yield* Clock.currentTimeMillis);
          const rows = yield* db
            .select({
              total: sql<
                string | null
              >`sum(coalesce((${agentRuns.details} -> 'usage' ->> 'estimatedCostUsd')::numeric, 0))`,
            })
            .from(agentRuns)
            .where(
              and(eq(agentRuns.installationId, installationId), gte(agentRuns.createdAt, since)),
            );
          const total = Number(rows[0]?.total ?? 0);
          return Number.isFinite(total) ? total : 0;
        }).pipe(Effect.mapError(dbError));

      const loadImpact = Effect.fn("Insights.impact")(function* (
        installationId: number,
        sinceDays: number,
        repoId?: number,
      ) {
        const since = new Date((yield* Clock.currentTimeMillis) - sinceDays * DAY);
        const rows = yield* db
          .select({
            id: findings.id,
            repoId: findings.repoId,
            repo: sql<string>`${repositories.owner} || '/' || ${repositories.name}`,
            prNumber: findings.prNumber,
            title: findings.title,
            path: findings.path,
            blocker: findings.blocker,
            severity: findings.severity,
            category: findings.category,
            status: findings.status,
            createdAt: findings.createdAt,
            updatedAt: findings.updatedAt,
          })
          .from(findings)
          .innerJoin(repositories, eq(repositories.id, findings.repoId))
          .where(
            and(
              eq(repositories.installationId, installationId),
              gte(findings.createdAt, since),
              ...(repoId === undefined ? [] : [eq(findings.repoId, repoId)]),
            ),
          );
        const rules = yield* db
          .select({
            id: memories.id,
            pattern: memories.pattern,
            category: memories.category,
            state: memories.state,
            appliedCount: memories.appliedCount,
            reinforcedCount: memories.reinforcedCount,
            weakenedCount: memories.weakenedCount,
          })
          .from(memories)
          .where(
            and(
              eq(memories.installationId, installationId),
              ...(repoId === undefined
                ? []
                : [or(isNull(memories.repoId), eq(memories.repoId, repoId))]),
            ),
          );
        return impact(sinceDays, rows, rules);
      }, Effect.mapError(dbError));

      return Insights.of({ overview: load, recentRuns, monthlySpend, impact: loadImpact });
    }),
  );
}
