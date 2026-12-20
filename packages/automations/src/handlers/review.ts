import { toPlanErrorPayload } from "@cucabot/billing";
import { defaultRepoConfig, resolveRepoConfig } from "@cucabot/config";
import { BRAND } from "@cucabot/contract";
import type { DbError } from "@cucabot/db";
import { type GitHubError, type PullRequest } from "@cucabot/github";
import { ClaimLostError, CurrentJob, type JobOf, NonRetryableError } from "@cucabot/jobs";
import { readLlmUsage } from "@cucabot/llm";
import { reviewAvailabilityReason } from "@cucabot/review";
import { Cause, Clock, Effect, Exit, Option, Schedule } from "effect";
import { cleanupReview, syncReviewState } from "../cleanupReview.ts";
import { loadRepoConfig } from "../repoConfig.ts";
import { pullReviewDedupeKey } from "../route.ts";
import {
  clearStatusComment,
  isAutoPullTrigger,
  planPrStatus,
  PUSH_REVIEW_DELAY,
  renderStatusNotice,
  reviewOwnsStatus,
  shouldAutoReview,
  updateReviewStatus,
  upsertStatusComment,
} from "../status.ts";

import { checkGate, makeHandlerContext } from "./shared.ts";

/** Pull request reviews and their cleanup. */
export const makeReviewHandlers = Effect.gen(function* () {
  const {
    appConfig,
    ownBotLogin,
    github,
    entitlements,
    reviewer,
    store,
    integrations,
    queue,
    repoContext,
    llmFor,
    formatPlanNotice,
  } = yield* makeHandlerContext;

  const runReview = (
    job: JobOf<"ReviewPullRequest">,
    isCancelled: Effect.Effect<boolean, DbError>,
    ensureClaim: Effect.Effect<void, ClaimLostError | DbError>,
  ) =>
    Effect.gen(function* () {
      const cancel = (pull?: PullRequest) =>
        ensureClaim.pipe(
          Effect.andThen(
            pull === undefined
              ? queue.cancelReviews(job, Effect.void)
              : syncReviewState(
                  queue,
                  store,
                  job,
                  github.forInstallation(job.installationId),
                  pull,
                ),
          ),
        );
      if (yield* isCancelled) {
        yield* cancel();
        return;
      }
      const context = yield* repoContext(job);
      if (!context.enabled) {
        return;
      }
      const pull = yield* context.client.getPull(context.coordinates, job.number);
      if (pull.state !== "open" || pull.merged) {
        yield* cancel(pull);
        return;
      }
      const rawConfig = yield* loadRepoConfig(
        context.client,
        context.coordinates,
        pull.base.ref,
        context.settings,
        "retry",
      );
      const publishNotice = (post: Effect.Effect<unknown, GitHubError>) =>
        Effect.gen(function* () {
          const result = yield* queue.withReviewLock(
            job,
            Effect.gen(function* () {
              if (yield* isCancelled) return false;
              const latest = yield* context.client.getPull(context.coordinates, job.number);
              if (latest.state !== "open" || latest.merged) return latest;
              if (Option.isSome(reviewAvailabilityReason(latest, rawConfig.reviews.onDraft)))
                return false;
              yield* post;
              return true;
            }),
          );
          if (result !== true) {
            yield* cancel(result === false ? undefined : result);
          }
        }).pipe(
          Effect.retry({
            while: (error) =>
              error._tag === "GitHubError" &&
              (error.status === undefined || error.status === 429 || error.status >= 500),
            schedule: Schedule.exponential("500 millis"),
            times: 3,
          }),
          Effect.catchTag("GitHubError", (error) =>
            Effect.logWarning("Review notice failed", error),
          ),
        );
      const dbConfig = yield* resolveRepoConfig([
        defaultRepoConfig,
        context.settings.defaults,
      ]).pipe(Effect.orElseSucceed(() => defaultRepoConfig));
      const statusKey = job.statusKey ?? undefined;
      const ownsStatus =
        job.statusKey === undefined
          ? reviewOwnsStatus(pull, job.trigger, rawConfig, dbConfig)
          : job.statusKey !== null;
      const clearStatus = (options?: { readonly clearStaleReviewNotices?: boolean }) =>
        ownsStatus || options?.clearStaleReviewNotices === true
          ? clearStatusComment(
              context.client,
              context.coordinates,
              job.number,
              ownBotLogin,
              ownsStatus ? statusKey : null,
              options,
            )
          : Effect.void;
      if (Option.isSome(reviewAvailabilityReason(pull, rawConfig.reviews.onDraft))) {
        yield* clearStatus();
        return;
      }
      if (job.headSha !== undefined && pull.head.sha !== job.headSha) {
        yield* Effect.logInfo(
          `Review skipped: superseded by newer commit (${job.headSha.slice(0, 7)} -> ${pull.head.sha.slice(0, 7)})`,
        );
        yield* clearStatus();
        // A newer push normally cancels this job before it runs. Getting here
        // means that push's webhook is late or arrived before this one, and may
        // have been cancelled by it. Queue the current head; the dedupe key
        // makes this a no-op when its review is already waiting or running.
        if (job.trigger === "synchronize" && shouldAutoReview(job.trigger, rawConfig)) {
          yield* queue.enqueue(
            {
              _tag: "ReviewPullRequest",
              installationId: job.installationId,
              repoId: job.repoId,
              owner: job.owner,
              repo: job.repo,
              number: job.number,
              mode: job.mode,
              trigger: job.trigger,
              headSha: pull.head.sha,
              statusKey: null,
            },
            {
              dedupeKey: pullReviewDedupeKey(job.repoId, job.number, pull.head.sha),
              delay: PUSH_REVIEW_DELAY,
            },
          );
        }
        return;
      }
      if (!shouldAutoReview(job.trigger, rawConfig)) {
        yield* clearStatus();
        return;
      }
      if (job.needsEligibilityCheck && isAutoPullTrigger(job.trigger)) {
        if (planPrStatus(pull, job.trigger, rawConfig).willReview) {
          const verified = { ...job, headSha: pull.head.sha, needsEligibilityCheck: false };
          const options = { dedupeKey: pullReviewDedupeKey(job.repoId, job.number, pull.head.sha) };
          yield* job.trigger === "synchronize"
            ? queue.replaceReviews(verified, options)
            : queue.enqueue(verified, options);
        }
        return;
      }
      const gate = yield* checkGate(
        entitlements
          .requireWithinRepoLimit(job.installationId)
          .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "reviews"))),
      );
      if (Option.isSome(gate)) {
        const notice = formatPlanNotice(gate.value);
        yield* store.recordRun({
          installationId: job.installationId,
          repoId: job.repoId,
          prNumber: job.number,
          kind: "review",
          status: "skipped",
          summary: gate.value.message,
          details: { planGate: toPlanErrorPayload(gate.value, appConfig.publicUrl) },
          durationMillis: 0,
        });
        yield* publishNotice(
          job.trigger === "command"
            ? context.client.createIssueComment(context.coordinates, job.number, notice, {
                retry: false,
              })
            : context.client.createCheckRun(
                context.coordinates,
                {
                  name: BRAND.displayName,
                  headSha: pull.head.sha,
                  status: "completed",
                  conclusion: "neutral",
                  title: "Review skipped (plan limit)",
                  summary: notice,
                },
                { retry: false },
              ),
        );
        yield* clearStatus();
        return;
      }
      const config = yield* entitlements.clampReviewConfig(job.installationId, rawConfig);
      const llm = yield* llmFor(job.installationId, "review", config, job.repoId).pipe(
        Effect.tapError((error) =>
          ownsStatus && error instanceof NonRetryableError
            ? publishNotice(
                (statusKey === undefined ? upsertStatusComment : updateReviewStatus)(
                  context.client,
                  context.coordinates,
                  job.number,
                  renderStatusNotice(`⚠️ Could not review this PR: ${error.message}`),
                  ownBotLogin,
                  statusKey,
                  { retry: false },
                ),
              )
            : Effect.void,
        ),
      );
      const claim = yield* CurrentJob;
      const llmStartedAt = yield* Clock.currentTimeMillis;
      let reviewRecorded = false;
      // The reviewer records usage only for a published review. Record every
      // other attempt that spent tokens too: failures, timeouts, skips and
      // copies stopped because they lost their claim.
      const recordUnpublishedUsage = (failed: boolean) =>
        Effect.gen(function* () {
          const usage = readLlmUsage(llm);
          if (reviewRecorded || usage.calls === 0) return;
          const finishedAt = yield* Clock.currentTimeMillis;
          yield* store.recordRun({
            installationId: job.installationId,
            repoId: job.repoId,
            prNumber: job.number,
            kind: "review",
            status: failed ? "failed" : "skipped",
            model: llm.model,
            summary: failed ? "review attempt did not finish" : "review not published",
            details: {
              source: "pr",
              usage,
              ...(claim === undefined ? {} : { jobId: claim.id, attempt: claim.attempts }),
            },
            durationMillis: finishedAt - llmStartedAt,
          });
        }).pipe(Effect.ignore);
      yield* Effect.gen(function* () {
        const [allowJira, allowClickup, allowNotion] = yield* Effect.all([
          entitlements.hasFeature(job.installationId, "jiraIntegration"),
          entitlements.hasFeature(job.installationId, "clickupIntegration"),
          entitlements.hasFeature(job.installationId, "notionIntegration"),
        ]);
        const jira =
          config.integrations.jiraValidation && allowJira
            ? yield* integrations.jiraCheck(
                job.installationId,
                pull.title,
                pull.head.ref,
                job.repoId,
              )
            : { key: Option.none<string>(), section: Option.none<string>() };
        const clickup =
          config.integrations.clickupValidation && allowClickup
            ? yield* integrations.clickupCheck(
                job.installationId,
                pull.title,
                pull.head.ref,
                pull.body ?? "",
                job.repoId,
              )
            : Option.none<string>();
        const notion =
          config.integrations.notionSync && allowNotion
            ? yield* integrations.notionCheck(job.installationId, pull.body ?? "", job.repoId)
            : Option.none<string>();
        const outcome = yield* reviewer.review({
          installationId: job.installationId,
          repoId: job.repoId,
          coordinates: context.coordinates,
          number: job.number,
          mode: job.mode,
          manual: job.trigger === "command",
          expectedHeadSha: pull.head.sha,
          isCancelled,
          withPublishLock: (effect) => queue.withReviewLock(job, effect),
          // A push can interrupt this job once the review is posted, before the
          // outcome arrives here; the flag keeps its usage from being recorded twice.
          onRecorded: Effect.sync(() => {
            reviewRecorded = true;
          }),
          ...(claim === undefined
            ? {}
            : {
                prepareCheck: (headSha) => {
                  const externalId = `cucabot-review:${claim.id}:${claim.attempts}`;
                  return queue
                    .recordReviewCheck(claim, { externalId, headSha })
                    .pipe(Effect.as(externalId));
                },
              }),
          client: context.client,
          config,
          llm,
          jiraKey: Option.getOrNull(jira.key),
          publicUrl: appConfig.publicUrl,
          extraSections: [
            ...Option.toArray(jira.section),
            ...Option.toArray(clickup),
            ...Option.toArray(notion),
          ],
        });
        if (outcome._tag === "Reviewed") reviewRecorded = true;
        if (outcome._tag === "Cancelled") {
          yield* cancel(outcome.pull);
          yield* clearStatus();
          return;
        }
        if (outcome._tag !== "Reviewed") {
          yield* Effect.logInfo(`Review skipped: ${outcome.reason}`);
          if (job.trigger === "command" && ownsStatus) {
            const postNotice =
              outcome._tag === "Superseded" || job.statusKey !== undefined
                ? updateReviewStatus
                : upsertStatusComment;
            yield* publishNotice(
              postNotice(
                context.client,
                context.coordinates,
                job.number,
                renderStatusNotice(`⏭️ Skipped this review: ${outcome.reason}.`),
                ownBotLogin,
                statusKey,
                { retry: false },
              ),
            );
          } else {
            yield* clearStatus();
          }
          return;
        }
        yield* clearStatus({ clearStaleReviewNotices: true });
      }).pipe(
        Effect.onExit((exit) =>
          // A newer push or a close cancels the job and interrupts the review.
          // That attempt was stopped, not failed.
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) && claim !== undefined
            ? queue.isReviewCancelled(claim).pipe(
                Effect.orElseSucceed(() => false),
                Effect.flatMap((stopped) => recordUnpublishedUsage(!stopped)),
              )
            : recordUnpublishedUsage(Exit.isFailure(exit)),
        ),
      );
    });

  const ReviewPullRequest = (job: JobOf<"ReviewPullRequest">) =>
    Effect.gen(function* () {
      const claim = yield* CurrentJob;
      const ownsClaim = claim === undefined ? Effect.succeed(true) : queue.ownsClaim(claim);
      // True after a merge or close, and also when this copy lost its claim.
      // Every publish checks it under the review lock, where `ownsClaim` holds
      // the job row so stale recovery cannot requeue it mid-publish.
      const isCancelled = queue
        .isPullClosed(job)
        .pipe(
          Effect.flatMap((closed) =>
            closed ? Effect.succeed(true) : ownsClaim.pipe(Effect.map((owned) => !owned)),
          ),
        );
      // A copy that lost its claim stops here instead of cancelling the job or
      // clearing status for the copy that replaced it.
      const ensureClaim =
        claim === undefined
          ? Effect.void
          : ownsClaim.pipe(
              Effect.flatMap((owned) =>
                owned ? Effect.succeed(true) : queue.isReviewCancelled(claim),
              ),
              Effect.flatMap((current) =>
                current
                  ? Effect.void
                  : Effect.fail(
                      new ClaimLostError({
                        message: `Review job ${claim.id} attempt ${claim.attempts} lost its claim`,
                      }),
                    ),
              ),
            );
      const awaitCancellation = Effect.gen(function* () {
        while (true) {
          yield* Effect.sleep("1 second");
          // A transient database error should leave the review running. The
          // publication guard still requires a successful state read.
          if (yield* isCancelled.pipe(Effect.orElseSucceed(() => false))) {
            yield* ensureClaim;
            yield* queue.cancelReviews(job, Effect.void);
            return;
          }
        }
      });
      yield* Effect.raceFirst(runReview(job, isCancelled, ensureClaim), awaitCancellation);
    });

  const CleanupReview = (job: JobOf<"CleanupReview">) =>
    cleanupReview(queue, job, github.forInstallation(job.installationId), ownBotLogin);

  return { ReviewPullRequest, CleanupReview };
});
