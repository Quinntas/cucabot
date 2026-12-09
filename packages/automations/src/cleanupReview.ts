import { BRAND } from "@cucabot/contract";
import type { GitHubClient, PullRequest } from "@cucabot/github";
import { decodeJob, type JobOf, type JobQueue } from "@cucabot/jobs";
import type { ReviewStore } from "@cucabot/review";
import { Effect, Option, Result } from "effect";
import { clearCancelledReviewStatus } from "./status.ts";

export const syncReviewState = (
  queue: JobQueue["Service"],
  store: ReviewStore["Service"],
  scope: Omit<JobOf<"CleanupReview">, "_tag">,
  client: GitHubClient,
  observed: PullRequest,
  options?: { readonly cancelDraft?: boolean },
) =>
  queue.cancelReviews(
    scope,
    (observed.merged
      ? Effect.succeed(observed)
      : Effect.suspend(() => client.getPull({ owner: scope.owner, repo: scope.repo }, scope.number))
    ).pipe(
      Effect.flatMap((pull) =>
        store.upsertPull(scope.installationId, scope.repoId, pull, undefined, {
          allowReopen: true,
        }),
      ),
    ),
    options,
  );

export const cleanupReview = (
  queue: JobQueue["Service"],
  job: JobOf<"CleanupReview">,
  client: GitHubClient,
  botLogin: string,
) =>
  Effect.gen(function* () {
    const coordinates = { owner: job.owner, repo: job.repo };
    if (job.orphanedStatusKey !== undefined) {
      return yield* clearCancelledReviewStatus(
        client,
        coordinates,
        job.number,
        botLogin,
        new Set([job.orphanedStatusKey]),
      );
    }
    const artifacts = yield* queue.reviewArtifactsForClosure(job);
    const keys = new Set<string | undefined>();
    const checksByHead = new Map<string, Set<string>>();
    for (const { payload, cancelled } of artifacts) {
      const decoded = yield* decodeJob(payload).pipe(Effect.option);
      if (Option.isSome(decoded) && decoded.value._tag === "ReviewPullRequest") {
        if (cancelled && decoded.value.statusKey !== null) {
          keys.add(decoded.value.statusKey);
        }
        for (const check of decoded.value.reviewChecks ?? []) {
          let ids = checksByHead.get(check.headSha);
          if (ids === undefined) {
            ids = new Set();
            checksByHead.set(check.headSha, ids);
          }
          ids.add(check.externalId);
        }
      }
    }
    const tasks = Array.from(checksByHead, ([headSha, ids]) =>
      Effect.gen(function* () {
        const checks = yield* client.listInProgressChecks(coordinates, headSha, BRAND.displayName);
        for (const check of checks) {
          if (check.external_id !== null && ids.has(check.external_id)) {
            yield* client
              .updateCheckRun(coordinates, check.id, {
                name: BRAND.displayName,
                headSha,
                status: "completed",
                conclusion: "cancelled",
                title: "Review cancelled",
                summary:
                  job.reason === "superseded"
                    ? "A newer commit was pushed while this review was in progress."
                    : "The pull request became ineligible while the review was in progress.",
              })
              .pipe(
                Effect.catchIf(
                  (error) => error.isNotFound,
                  () => Effect.void,
                ),
              );
          }
        }
      }).pipe(
        Effect.catchIf(
          (error) => error.isNotFound,
          () => Effect.void,
        ),
      ),
    );
    if (keys.size > 0) {
      tasks.push(clearCancelledReviewStatus(client, coordinates, job.number, botLogin, keys));
    }
    const results = yield* Effect.forEach(tasks, Effect.result, { concurrency: 4 });
    const failure = results.find(Result.isFailure);
    if (failure !== undefined) {
      return yield* failure.failure;
    }
  });
