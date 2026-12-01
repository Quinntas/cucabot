import {
  agentRuns,
  type AgentRunKind,
  Db,
  dbError,
  type DbError,
  findings,
  pullRequests,
  repositories,
} from "@cucabot/db";
import { and, desc, eq, gte } from "drizzle-orm";
import { Clock, Context, Effect, Layer } from "effect";
import { type Overview, overview } from "./metrics.ts";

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
    overview(installationId: number, sinceDays: number): Effect.Effect<Overview, DbError>;
    recentRuns(
      installationId: number,
      kind: AgentRunKind | undefined,
      limit: number,
    ): Effect.Effect<ReadonlyArray<RunRecord>, DbError>;
  }
>()("@cucabot/insights/Insights") {
  static readonly layer = Layer.effect(
    Insights,
    Effect.gen(function* () {
      const db = yield* Db;

      const load = Effect.fn("Insights.overview")(function* (
        installationId: number,
        sinceDays: number,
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
            and(eq(pullRequests.installationId, installationId), gte(pullRequests.openedAt, since)),
          );
        const findingRows = yield* db
          .select({
            severity: findings.severity,
            category: findings.category,
            status: findings.status,
          })
          .from(findings)
          .innerJoin(repositories, eq(repositories.id, findings.repoId))
          .where(
            and(eq(repositories.installationId, installationId), gte(findings.createdAt, since)),
          );
        const runs = yield* db
          .select({
            kind: agentRuns.kind,
            status: agentRuns.status,
            model: agentRuns.model,
            durationMillis: agentRuns.durationMillis,
          })
          .from(agentRuns)
          .where(
            and(eq(agentRuns.installationId, installationId), gte(agentRuns.createdAt, since)),
          );
        return overview(sinceDays, pulls, findingRows, runs);
      }, Effect.mapError(dbError));

      const recentRuns = (installationId: number, kind: AgentRunKind | undefined, limit: number) =>
        db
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
          .where(
            kind === undefined
              ? eq(agentRuns.installationId, installationId)
              : and(eq(agentRuns.installationId, installationId), eq(agentRuns.kind, kind)),
          )
          .orderBy(desc(agentRuns.createdAt))
          .limit(limit)
          .pipe(Effect.mapError(dbError));

      return Insights.of({ overview: load, recentRuns });
    }),
  );
}
