import { DryRunReviewInput, RerunReviewInput, UpdateFindingStatusInput } from "@cucabot/contract";
import { InvalidInputError, NotFoundError } from "@cucabot/core";
import { Clock, Effect, Layer, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { respond } from "../respond.ts";
import { runningJobsToActivity } from "../runningJobs.ts";
import {
  InstallationParams,
  RepositoryParams,
  ReviewParams,
  ReviewFindingParams,
  StoredReviewDetails,
  decodeStoredReviewDetails,
  InsightsQuery,
  RunsQuery,
  body,
  makeApiContext,
} from "./shared.ts";

/** A dry run's findings live on the run only; the PR's stored findings aren't its own. */
const isDryRun = (details: unknown) =>
  Option.match(decodeStoredReviewDetails(details), {
    onNone: () => false,
    onSome: (decoded) => decoded.source === "dry_run",
  });

/** Insights, agent runs, review details, reruns, and finding status. */
export const ReviewRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const { router, tenancy, entitlements, insights, store, queue, authorize, audit } =
      yield* makeApiContext;

    yield* router.add(
      "GET",
      "/api/installations/:id/insights",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(InsightsQuery);
          const requested = Math.min(365, Math.max(1, query.days ?? 30));
          const { days } = yield* entitlements.clampInsightsDays(params.id, requested);
          return yield* insights.overview(params.id, days, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/impact",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(InsightsQuery);
          const requested = Math.min(365, Math.max(1, query.days ?? 90));
          const { days } = yield* entitlements.clampInsightsDays(params.id, requested);
          return yield* insights.impact(params.id, days, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/runs",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(RunsQuery);
          const limit = Math.min(200, query.limit ?? 50);
          const [now, runningJobs, completedRuns] = yield* Effect.all([
            Clock.currentTimeMillis,
            queue.listRunning(params.id),
            insights.recentRuns(params.id, query.kind, limit, query.repoId),
          ]);
          const runningRuns = runningJobsToActivity(runningJobs, now, {
            ...(query.kind === undefined ? {} : { kind: query.kind }),
            ...(query.repoId === undefined ? {} : { repoId: query.repoId }),
          });
          return [...runningRuns, ...completedRuns].slice(0, limit);
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/reviews/:reviewId",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(ReviewParams);
          const runOption = yield* store.getRun(params.id, params.reviewId);
          if (Option.isNone(runOption) || runOption.value.kind !== "review") {
            return yield* new NotFoundError({ entity: "review", id: params.reviewId });
          }
          const run = runOption.value;
          const details: typeof StoredReviewDetails.Type = Option.getOrElse(
            decodeStoredReviewDetails(run.details),
            (): typeof StoredReviewDetails.Type => ({}),
          );
          const repoOption =
            run.repoId === null ? Option.none() : yield* tenancy.getRepository(run.repoId);
          const repoFullName = Option.isSome(repoOption)
            ? `${repoOption.value.owner}/${repoOption.value.name}`
            : null;
          const pullOption =
            run.repoId !== null && run.prNumber !== null
              ? yield* store.getPull({ repoId: run.repoId, number: run.prNumber })
              : Option.none();
          const prFindings =
            run.repoId !== null && run.prNumber !== null && details.source !== "dry_run"
              ? yield* store.findingsFor({ repoId: run.repoId, number: run.prNumber })
              : [];

          const headSha =
            details.headSha ?? Option.map(pullOption, (p) => p.headSha).pipe(Option.getOrNull);
          const statusByFingerprint = new Map(
            prFindings.map((row) => [row.fingerprint, row.status] as const),
          );
          const commentByFingerprint = new Map(
            prFindings
              .filter((row) => row.commentId !== null)
              .map((row) => [row.fingerprint, row.commentId] as const),
          );

          const normalizedFindings =
            details.findings !== undefined
              ? details.findings.map((finding) => {
                  const fp =
                    finding.fingerprint ?? `${finding.path}:${finding.line ?? 0}:${finding.title}`;
                  return {
                    fingerprint: fp,
                    path: finding.path,
                    line: finding.line,
                    endLine: finding.endLine ?? null,
                    severity: finding.severity,
                    category: finding.category,
                    blocker: finding.blocker,
                    confidence: finding.confidence,
                    title: finding.title,
                    explanation: finding.explanation,
                    ...(finding.impact === undefined ? {} : { impact: finding.impact }),
                    suggestion: finding.suggestion ?? null,
                    ...(finding.diffSnippet === undefined
                      ? {}
                      : { diffSnippet: finding.diffSnippet }),
                    ...(finding.agentPrompt === undefined
                      ? {}
                      : { agentPrompt: finding.agentPrompt }),
                    placement: finding.placement ?? ("inline" as const),
                    status: statusByFingerprint.get(fp) ?? ("open" as const),
                    ...(finding.evidence === undefined ? {} : { evidence: finding.evidence }),
                    commentId: finding.commentId ?? commentByFingerprint.get(fp) ?? null,
                  };
                })
              : prFindings
                  .filter((row) => headSha === null || row.reviewSha === headSha)
                  .map((row) => ({
                    fingerprint: row.fingerprint,
                    path: row.path,
                    line: row.line,
                    endLine: null,
                    severity: row.severity,
                    category: row.category,
                    blocker: row.blocker,
                    confidence: row.confidence,
                    title: row.title,
                    explanation: row.body,
                    suggestion: null,
                    placement: "inline" as const,
                    status: row.status,
                    commentId: row.commentId,
                  }));

          const secrets = details.secrets ?? [];
          const visible = normalizedFindings.filter((f) => f.placement !== "suppressed");
          const blockerCount = visible.filter((f) => f.blocker || f.severity === "critical").length;
          const bySeverity = {
            critical: visible.filter((f) => f.severity === "critical").length,
            high: visible.filter((f) => f.severity === "high").length,
            medium: visible.filter((f) => f.severity === "medium").length,
            low: visible.filter((f) => f.severity === "low").length,
            info: visible.filter((f) => f.severity === "info").length,
          };
          const categoryCounts = new Map<string, number>();
          for (const finding of visible) {
            categoryCounts.set(finding.category, (categoryCounts.get(finding.category) ?? 0) + 1);
          }
          const byCategory = [...categoryCounts.entries()]
            .map(([category, count]) => ({ category, count }))
            .toSorted((left, right) => right.count - left.count);
          const byStatus = {
            open: visible.filter((f) => f.status === "open").length,
            fixed: visible.filter((f) => f.status === "fixed" || f.status === "resolved").length,
            dismissed: visible.filter((f) => f.status === "dismissed").length,
            unaddressed: visible.filter((f) => f.status === "unaddressed").length,
          };
          const avgConfidence =
            visible.length === 0
              ? 0
              : Math.round(
                  (visible.reduce((sum, f) => sum + f.confidence, 0) / visible.length) * 100,
                ) / 100;

          const inferredVerdict =
            details.verdict ??
            (run.summary?.startsWith("needs_changes") || blockerCount > 0 || secrets.length > 0
              ? "needs_changes"
              : "ready_to_merge");

          const filePaths = details.filePaths ?? [
            ...new Set(normalizedFindings.map((finding) => finding.path)),
          ];
          const pull = Option.getOrUndefined(pullOption);
          const source = details.source ?? (run.prNumber !== null ? "pr" : "cli");
          const prUrl =
            repoFullName !== null && run.prNumber !== null
              ? `https://github.com/${repoFullName}/pull/${run.prNumber}`
              : null;

          return {
            id: run.id,
            installationId: run.installationId,
            repoId: run.repoId,
            repoFullName,
            prNumber: run.prNumber,
            prUrl,
            source,
            status: run.status,
            verdict: inferredVerdict,
            title:
              details.title ??
              pull?.title ??
              (run.prNumber !== null ? `Pull Request #${run.prNumber}` : "CLI Local Review"),
            author: details.author ?? pull?.author ?? null,
            headSha,
            headRef: details.headRef ?? pull?.headRef ?? null,
            baseRef: details.baseRef ?? pull?.baseRef ?? null,
            incremental: details.incremental ?? false,
            sensitivity: details.sensitivity ?? null,
            model: run.model,
            summary: run.summary,
            durationMillis: run.durationMillis,
            createdAt: run.createdAt.toISOString(),
            metrics: {
              reviewedFiles: details.reviewedFiles ?? filePaths.length,
              additions: details.additions ?? pull?.additions ?? 0,
              deletions: details.deletions ?? pull?.deletions ?? 0,
              totalFindings: visible.length,
              blockerCount,
              secretCount: secrets.length,
              resolvedSinceLastCount: details.fixed ?? details.resolvedTitles?.length ?? 0,
              avgConfidence,
              bySeverity,
              byCategory,
              byStatus,
            },
            filePaths,
            omittedFiles: details.omittedFiles ?? [],
            guidelinesApplied: details.guidelinesApplied ?? [],
            ...(details.memoriesApplied === undefined
              ? {}
              : { memoriesApplied: details.memoriesApplied }),
            ...(details.contextSummary === undefined
              ? {}
              : { contextSummary: details.contextSummary }),
            ...(details.usage === undefined ? {} : { usage: details.usage }),
            resolvedTitles: details.resolvedTitles ?? [],
            secrets,
            findings: normalizedFindings,
            ...(details.risk === undefined ? {} : { risk: details.risk }),
            ...(details.approval === undefined ? {} : { approval: details.approval }),
            ...(details.dependencyFindings === undefined
              ? {}
              : { dependencyFindings: details.dependencyFindings }),
            ...(details.fixAllPrompt === undefined ? {} : { fixAllPrompt: details.fixAllPrompt }),
          };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/reviews/:reviewId/rerun",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(ReviewParams);
          const input = yield* body(RerunReviewInput);
          const runOption = yield* store.getRun(params.id, params.reviewId);
          if (Option.isNone(runOption) || runOption.value.kind !== "review") {
            return yield* new NotFoundError({ entity: "review", id: params.reviewId });
          }
          const run = runOption.value;
          if (run.repoId === null || run.prNumber === null || isDryRun(run.details)) {
            return yield* new InvalidInputError({
              message: "Only pull request reviews can be rerun from the dashboard",
            });
          }
          const repository = yield* tenancy.getRepository(run.repoId);
          if (Option.isNone(repository) || repository.value.installationId !== params.id) {
            return yield* new NotFoundError({ entity: "repository", id: String(run.repoId) });
          }
          const scope = {
            installationId: params.id,
            repoId: repository.value.id,
            owner: repository.value.owner,
            repo: repository.value.name,
            number: run.prNumber,
          };
          const queued = yield* queue.enqueue(
            { _tag: "ReviewPullRequest", ...scope, mode: input.mode, trigger: "command" },
            { dedupeKey: `dashboard-rerun:${scope.repoId}:${scope.number}` },
          );
          if (!queued && (yield* queue.isPullClosed(scope))) {
            return yield* new InvalidInputError({
              message: `Pull request #${scope.number} is closed and cannot be reviewed again`,
            });
          }
          return { queued, mode: input.mode, prNumber: scope.number };
        }),
        202,
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/repositories/:repoId/dry-run",
      respond(
        Effect.gen(function* () {
          const { session, params } = yield* authorize(RepositoryParams, "admin");
          const input = yield* body(DryRunReviewInput);
          const repository = yield* tenancy.getRepository(params.repoId);
          if (Option.isNone(repository) || repository.value.installationId !== params.id) {
            return yield* new NotFoundError({ entity: "repository", id: String(params.repoId) });
          }
          const queued = yield* queue.enqueue(
            {
              _tag: "DryRunReview",
              installationId: params.id,
              repoId: repository.value.id,
              owner: repository.value.owner,
              repo: repository.value.name,
              number: input.number,
              requestedBy: session.name,
            },
            { dedupeKey: `dry-run:${repository.value.id}:${input.number}` },
          );
          if (queued) {
            yield* audit(session, {
              installationId: params.id,
              repoId: repository.value.id,
              action: "review.dry_run",
              target: `${repository.value.owner}/${repository.value.name}#${input.number}`,
            });
          }
          return { queued, prNumber: input.number };
        }),
        202,
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/reviews/:reviewId/findings/:fingerprint",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(ReviewFindingParams);
          const input = yield* body(UpdateFindingStatusInput);
          const runOption = yield* store.getRun(params.id, params.reviewId);
          if (Option.isNone(runOption) || runOption.value.kind !== "review") {
            return yield* new NotFoundError({ entity: "review", id: params.reviewId });
          }
          const run = runOption.value;
          if (
            run.repoId === null ||
            run.prNumber === null ||
            isDryRun(run.details) ||
            store.setStatusByFingerprint === undefined
          ) {
            return yield* new NotFoundError({ entity: "finding", id: params.fingerprint });
          }
          const updated = yield* store.setStatusByFingerprint(
            { repoId: run.repoId, number: run.prNumber },
            params.fingerprint,
            input.status,
          );
          if (!updated) {
            return yield* new NotFoundError({ entity: "finding", id: params.fingerprint });
          }
          return { updated: true, status: input.status };
        }),
      ),
    );
  }),
);
