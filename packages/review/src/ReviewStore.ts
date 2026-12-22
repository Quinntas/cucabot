import {
  agentRuns,
  type AgentRunKind,
  type AgentRunStatus,
  Db,
  dbError,
  type DbError,
  findings,
  type FindingStatus,
  pullRequests,
} from "@cucabot/db";
import type { PullRequest } from "@cucabot/github";
import { ReviewOmittedFile } from "@cucabot/contract";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { PreparedFinding } from "./finding.ts";
import type { OmittedFile } from "./plan.ts";

export type PullRequestRow = typeof pullRequests.$inferSelect;
export type FindingRow = typeof findings.$inferSelect;
export type AgentRunRow = typeof agentRuns.$inferSelect;

export interface PullKey {
  readonly repoId: number;
  readonly number: number;
}

export interface SavedFinding {
  readonly finding: PreparedFinding;
  readonly commentId: number | null;
}

export interface AgentRunInput {
  readonly id?: string;
  readonly installationId: number;
  readonly repoId?: number;
  readonly prNumber?: number;
  readonly kind: AgentRunKind;
  readonly status: AgentRunStatus;
  readonly model?: string;
  readonly summary?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly durationMillis: number;
}

const decodeOmittedFiles = Schema.decodeUnknownOption(Schema.Array(ReviewOmittedFile));

const toDate = (value: string | null) => (value === null ? null : new Date(value));

const stateOf = (pull: PullRequest) =>
  pull.merged || pull.merged_at !== null ? "merged" : pull.state;

const byKey = (key: PullKey) =>
  and(eq(pullRequests.repoId, key.repoId), eq(pullRequests.number, key.number));

/** Persistence for pull request state, findings and agent run history. */
export class ReviewStore extends Context.Service<
  ReviewStore,
  {
    upsertPull(
      installationId: number,
      repoId: number,
      pull: PullRequest,
      jiraKey?: string | null,
      options?: { readonly allowReopen?: boolean },
    ): Effect.Effect<PullRequestRow, DbError>;
    getPull(key: PullKey): Effect.Effect<Option.Option<PullRequestRow>, DbError>;
    /** Pull requests in a repository that are tracked as open. */
    openPulls(repoId: number): Effect.Effect<ReadonlyArray<PullRequestRow>, DbError>;
    markReviewed(
      key: PullKey,
      sha: string,
      previousSha: string | null,
    ): Effect.Effect<boolean, DbError>;
    setSummaryComment(key: PullKey, commentId: number): Effect.Effect<void, DbError>;
    saveFindings(
      key: PullKey,
      sha: string,
      saved: ReadonlyArray<SavedFinding>,
    ): Effect.Effect<void, DbError>;
    findingsFor(key: PullKey): Effect.Effect<ReadonlyArray<FindingRow>, DbError>;
    findingByComment(commentId: number): Effect.Effect<Option.Option<FindingRow>, DbError>;
    /** Update open/resolved/dismissed status by GitHub review comment id. */
    setStatusByComments(
      commentIds: ReadonlyArray<number>,
      status: "dismissed" | "resolved" | "open",
    ): Effect.Effect<void, DbError>;
    markFixed(ids: ReadonlyArray<string>): Effect.Effect<ReadonlyArray<FindingRow>, DbError>;
    /** Findings still open when their pull request merged; returns how many changed. */
    markUnaddressed(ids: ReadonlyArray<string>): Effect.Effect<number, DbError>;
    /** Updates a finding's status by PR key + fingerprint; returns true when at least one row matched. */
    setStatusByFingerprint?(
      key: PullKey,
      fingerprint: string,
      status: FindingStatus,
    ): Effect.Effect<boolean, DbError>;
    /** Fingerprints dismissed anywhere in the repository. */
    dismissedFingerprints(repoId: number): Effect.Effect<ReadonlySet<string>, DbError>;
    recordRun(input: AgentRunInput): Effect.Effect<string, DbError>;
    getRun(
      installationId: number,
      runId: string,
    ): Effect.Effect<Option.Option<AgentRunRow>, DbError>;
    /** Files the latest posted review of a pull request left out because of the review limits. */
    lastOmittedFiles(
      installationId: number,
      key: PullKey,
    ): Effect.Effect<ReadonlyArray<OmittedFile>, DbError>;
    countRuns(
      installationId: number,
      repoId: number,
      prNumber: number,
      kind: AgentRunKind,
      sinceSha?: string,
    ): Effect.Effect<number, DbError>;
  }
>()("@cucabot/review/ReviewStore") {
  static readonly layer = Layer.effect(
    ReviewStore,
    Effect.gen(function* () {
      const db = yield* Db;

      const upsertPull = (
        installationId: number,
        repoId: number,
        pull: PullRequest,
        jiraKey: string | null = null,
        options?: { readonly allowReopen?: boolean },
      ) => {
        const values = {
          repoId,
          number: pull.number,
          installationId,
          title: pull.title,
          author: pull.user.login,
          state: stateOf(pull),
          draft: pull.draft,
          headSha: pull.head.sha,
          headRef: pull.head.ref,
          baseRef: pull.base.ref,
          additions: pull.additions,
          deletions: pull.deletions,
          jiraKey,
          openedAt: new Date(pull.created_at),
          mergedAt: toDate(pull.merged_at),
          closedAt: toDate(pull.closed_at),
        } as const;
        const { repoId: _repoId, number: _number, openedAt: _openedAt, ...updates } = values;
        // Only a fresh PR read under the review lock can reopen a tracked PR.
        const preserveClosure = sql`${pullRequests.state} = 'merged' or (
          ${pullRequests.state} = 'closed' and excluded.state = 'open'
          and ${options?.allowReopen !== true}
        )`;
        return db
          .insert(pullRequests)
          .values(values)
          .onConflictDoUpdate({
            target: [pullRequests.repoId, pullRequests.number],
            set: {
              ...updates,
              state: sql`case when ${preserveClosure} then ${pullRequests.state} else excluded.state end`,
              mergedAt: sql`coalesce(excluded.merged_at, ${pullRequests.mergedAt})`,
              closedAt: sql`case when ${preserveClosure}
                then ${pullRequests.closedAt} else excluded.closed_at end`,
            },
          })
          .returning()
          .pipe(
            Effect.flatMap(([row]) =>
              row === undefined ? Effect.die("upsert returned no row") : Effect.succeed(row),
            ),
            Effect.mapError(dbError),
          );
      };

      const openPulls = (repoId: number) =>
        db
          .select()
          .from(pullRequests)
          .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, "open")))
          .pipe(Effect.mapError(dbError));

      const getPull = (key: PullKey) =>
        db
          .select()
          .from(pullRequests)
          .where(byKey(key))
          .limit(1)
          .pipe(
            Effect.map((rows) => Option.fromNullishOr(rows[0])),
            Effect.mapError(dbError),
          );

      const markReviewed = (key: PullKey, sha: string, previousSha: string | null) =>
        db
          .update(pullRequests)
          .set({
            lastReviewedSha: sha,
            firstReviewAt: sql`coalesce(${pullRequests.firstReviewAt}, now())`,
          })
          .where(
            and(
              byKey(key),
              or(
                eq(pullRequests.lastReviewedSha, sha),
                previousSha === null
                  ? isNull(pullRequests.lastReviewedSha)
                  : eq(pullRequests.lastReviewedSha, previousSha),
              ),
            ),
          )
          .returning({ lastReviewedSha: pullRequests.lastReviewedSha })
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.mapError(dbError),
          );

      const setSummaryComment = (key: PullKey, commentId: number) =>
        db
          .update(pullRequests)
          .set({ summaryCommentId: commentId })
          .where(byKey(key))
          .pipe(Effect.asVoid, Effect.mapError(dbError));

      const saveFindings = (key: PullKey, sha: string, saved: ReadonlyArray<SavedFinding>) =>
        saved.length === 0
          ? Effect.void
          : db
              .insert(findings)
              .values(
                saved.map(({ finding, commentId }) => ({
                  repoId: key.repoId,
                  prNumber: key.number,
                  fingerprint: finding.fingerprint,
                  path: finding.path,
                  line: finding.line,
                  severity: finding.severity,
                  category: finding.category,
                  blocker: finding.blocker,
                  confidence: finding.confidence,
                  title: finding.title,
                  body: finding.explanation,
                  commentId,
                  reviewSha: sha,
                })),
              )
              .pipe(Effect.asVoid, Effect.mapError(dbError));

      const findingsFor = (key: PullKey) =>
        db
          .select()
          .from(findings)
          .where(and(eq(findings.repoId, key.repoId), eq(findings.prNumber, key.number)))
          .pipe(Effect.mapError(dbError));

      const findingByComment = (commentId: number) =>
        db
          .select()
          .from(findings)
          .where(eq(findings.commentId, commentId))
          .limit(1)
          .pipe(
            Effect.map((rows) => Option.fromNullishOr(rows[0])),
            Effect.mapError(dbError),
          );

      const setStatusByComments = (
        commentIds: ReadonlyArray<number>,
        status: "dismissed" | "resolved" | "open",
      ) =>
        commentIds.length === 0
          ? Effect.void
          : db
              .update(findings)
              .set({ status })
              .where(
                and(
                  inArray(findings.commentId, [...commentIds]),
                  status === "open"
                    ? inArray(findings.status, ["dismissed", "resolved"])
                    : eq(findings.status, "open"),
                ),
              )
              .pipe(Effect.asVoid, Effect.mapError(dbError));

      const markFixed = (ids: ReadonlyArray<string>) =>
        ids.length === 0
          ? Effect.succeed([])
          : db
              .update(findings)
              .set({ status: "fixed" })
              .where(and(inArray(findings.id, [...ids]), eq(findings.status, "open")))
              .returning()
              .pipe(Effect.mapError(dbError));

      const markUnaddressed = (ids: ReadonlyArray<string>) =>
        ids.length === 0
          ? Effect.succeed(0)
          : db
              .update(findings)
              .set({ status: "unaddressed" })
              .where(and(inArray(findings.id, [...ids]), eq(findings.status, "open")))
              .returning({ id: findings.id })
              .pipe(
                Effect.map((rows) => rows.length),
                Effect.mapError(dbError),
              );

      const setStatusByFingerprint = (key: PullKey, fp: string, status: FindingStatus) =>
        db
          .update(findings)
          .set({ status })
          .where(
            and(
              eq(findings.repoId, key.repoId),
              eq(findings.prNumber, key.number),
              eq(findings.fingerprint, fp),
            ),
          )
          .returning({ id: findings.id })
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.mapError(dbError),
          );

      const dismissedFingerprints = (repoId: number) =>
        db
          .selectDistinct({ fingerprint: findings.fingerprint })
          .from(findings)
          .where(and(eq(findings.repoId, repoId), eq(findings.status, "dismissed")))
          .pipe(
            Effect.map((rows) => new Set(rows.map((row) => row.fingerprint))),
            Effect.mapError(dbError),
          );

      const recordRun = (input: AgentRunInput) =>
        db
          .insert(agentRuns)
          .values({
            ...(input.id === undefined ? {} : { id: input.id }),
            installationId: input.installationId,
            repoId: input.repoId ?? null,
            prNumber: input.prNumber ?? null,
            kind: input.kind,
            status: input.status,
            model: input.model ?? null,
            summary: input.summary ?? null,
            details: input.details ?? {},
            durationMillis: Math.round(input.durationMillis),
          })
          .returning({ id: agentRuns.id })
          .pipe(
            Effect.map(([row]) => row?.id ?? input.id ?? ""),
            Effect.mapError(dbError),
          );

      const getRun = (installationId: number, runId: string) =>
        db
          .select()
          .from(agentRuns)
          .where(and(eq(agentRuns.installationId, installationId), eq(agentRuns.id, runId)))
          .limit(1)
          .pipe(
            Effect.map((rows) => Option.fromNullishOr(rows[0])),
            Effect.mapError(dbError),
          );

      const lastOmittedFiles = (installationId: number, key: PullKey) =>
        db
          .select({ omitted: sql<unknown>`${agentRuns.details}->'omittedFiles'` })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.installationId, installationId),
              eq(agentRuns.repoId, key.repoId),
              eq(agentRuns.prNumber, key.number),
              eq(agentRuns.kind, "review"),
              eq(agentRuns.status, "succeeded"),
              // Dry runs are recorded too, but nothing they left out was ever posted.
              sql`${agentRuns.details}->>'source' = 'pr'`,
            ),
          )
          .orderBy(desc(agentRuns.createdAt))
          .limit(1)
          .pipe(
            Effect.map((rows) =>
              Option.getOrElse(
                decodeOmittedFiles(rows[0]?.omitted),
                (): ReadonlyArray<OmittedFile> => [],
              ),
            ),
            Effect.mapError(dbError),
          );

      const countRuns = (
        installationId: number,
        repoId: number,
        prNumber: number,
        kind: AgentRunKind,
        sinceSha?: string,
      ) =>
        db
          .select({ id: agentRuns.id, details: agentRuns.details })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.installationId, installationId),
              eq(agentRuns.repoId, repoId),
              eq(agentRuns.prNumber, prNumber),
              eq(agentRuns.kind, kind),
            ),
          )
          .pipe(
            Effect.map(
              (rows) =>
                rows.filter((row) => sinceSha === undefined || row.details["headSha"] === sinceSha)
                  .length,
            ),
            Effect.mapError(dbError),
          );

      return ReviewStore.of({
        openPulls,
        upsertPull,
        getPull,
        markReviewed,
        setSummaryComment,
        saveFindings,
        findingsFor,
        findingByComment,
        setStatusByComments,
        markFixed,
        markUnaddressed,
        setStatusByFingerprint,
        dismissedFingerprints,
        recordRun,
        getRun,
        lastOmittedFiles,
        countRuns,
      });
    }),
  );
}
