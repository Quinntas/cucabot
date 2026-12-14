import { helpText } from "@cucabot/commands";
import { AppConfig, botLogin, type InvalidRepoConfigError } from "@cucabot/config";
import type { DbError } from "@cucabot/db";
import {
  decodeWebhook,
  GitHubApp,
  type GitHubError,
  verifySignature,
  WebhookError,
  type WebhookEvent,
} from "@cucabot/github";
import { JobQueue, type SupersededReview } from "@cucabot/jobs";
import { Memories } from "@cucabot/memory";
import { ReviewStore } from "@cucabot/review";
import { Tenancy } from "@cucabot/tenancy";
import { Context, Effect, Layer, Match, Option, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import { syncReviewState } from "./cleanupReview.ts";
import { loadRepoConfig } from "./repoConfig.ts";
import { type Action, type RepoRef, routeWebhook } from "./route.ts";
import {
  clearStatusComment,
  createReviewStatus,
  editReviewStatus,
  isAutoPullTrigger,
  planPrStatus,
  renderSupersededStatus,
  upsertStatusComment,
} from "./status.ts";

export interface Delivery {
  readonly event: string;
  readonly deliveryId: string;
  readonly signature: string | undefined;
  readonly body: string;
}

const repoIdOf = (action: Action): number | undefined => {
  switch (action._tag) {
    case "Enqueue":
      return "repoId" in action.job ? action.job.repoId : undefined;
    case "TrackPull":
    case "React":
    case "Reply":
    case "Remember":
    case "NotifyWorking":
      return action.ref.repoId;
    case "UpsertInstallation":
    case "RemoveInstallation":
    case "SuspendInstallation":
    case "UpsertRepositories":
    case "RemoveRepositories":
    case "SetFindingStatus":
      return undefined;
  }
};

const REMEMBER_PERMISSIONS = new Set(["admin", "maintain", "write"]);

/** Pure: the rule as stored: one line, trimmed, at most 500 characters. */
export const rememberedRule = (text: string): string => {
  const line = text.replaceAll(/\s+/g, " ").trim();
  return line.length > 500 ? `${line.slice(0, 499)}…` : line;
};

export class Automations extends Context.Service<
  Automations,
  {
    /** Verifies, decodes, routes and executes a GitHub webhook delivery. */
    ingest(
      delivery: Delivery,
    ): Effect.Effect<
      ReadonlyArray<Action["_tag"]>,
      WebhookError | DbError | GitHubError | InvalidRepoConfigError
    >;
    /**
     * Runs an event the server built itself (no signature), through the same routing
     * as a delivery. Used to catch up on deliveries that never arrived.
     */
    replay(
      event: WebhookEvent,
    ): Effect.Effect<ReadonlyArray<Action["_tag"]>, DbError | GitHubError | InvalidRepoConfigError>;
  }
>()("@cucabot/automations/Automations") {
  static readonly layer = Layer.effect(
    Automations,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const queue = yield* JobQueue;
      const tenancy = yield* Tenancy;
      const store = yield* ReviewStore;
      const github = yield* GitHubApp;
      const memories = yield* Effect.serviceOption(Memories);
      const context = { appSlug: config.github.appSlug, botLogin: botLogin(config) };
      const help = helpText(config.github.appSlug);
      const retryStatusCleanup = (ref: RepoRef, number: number, key: string) =>
        queue.enqueue(
          { _tag: "CleanupReview", ...ref, number, orphanedStatusKey: key },
          { dedupeKey: `cleanup-review-status:${key}` },
        );

      /** Stores a rule someone with write access asked the bot to remember, then replies. */
      const rememberRule = (input: Extract<Action, { readonly _tag: "Remember" }>) =>
        Effect.gen(function* () {
          const client = github.forInstallation(input.ref.installationId);
          const coordinates = { owner: input.ref.owner, repo: input.ref.repo };
          const reply = (body: string) =>
            client.createIssueComment(coordinates, input.number, body).pipe(Effect.asVoid);
          const permission = yield* client
            .getCollaboratorPermission(coordinates, input.author)
            .pipe(Effect.orElseSucceed(() => "none"));
          if (!REMEMBER_PERMISSIONS.has(permission)) {
            return yield* reply(
              `@${input.author} only people with write access to this repository can teach me rules.`,
            );
          }
          if (Option.isNone(memories)) {
            return yield* reply(`@${input.author} memory is not available on this server.`);
          }
          const repository = yield* client.getRepository(coordinates);
          const settings = yield* tenancy.effectiveSettings(
            input.ref.installationId,
            input.ref.repoId,
          );
          const repoConfig = yield* loadRepoConfig(
            client,
            coordinates,
            repository.default_branch,
            settings,
          );
          const rule = rememberedRule(input.rule);
          yield* memories.value.remember({
            installationId: input.ref.installationId,
            repoId: input.ref.repoId,
            category: "convention",
            pattern: rule,
            rationale: `Asked by @${input.author} on ${input.ref.owner}/${input.ref.repo}#${input.number}.`,
            pathGlob: null,
            source: `${input.ref.owner}/${input.ref.repo}#${input.number} (@${input.author})`,
            requireApproval: repoConfig.memory.requireApproval,
          });
          yield* reply(
            repoConfig.memory.requireApproval
              ? `@${input.author} noted: _${rule}_\n\nAn admin needs to approve it on the Memory page before reviews use it.`
              : `@${input.author} got it. I'll apply this in future reviews: _${rule}_`,
          );
        });

      const execute = (action: Action, reviewStatusKey?: string, willReview?: boolean) =>
        Effect.gen(function* () {
          const repoId = repoIdOf(action);
          if (repoId !== undefined && !(yield* tenancy.isRepositoryEnabled(repoId))) {
            yield* Effect.logDebug("Skipping action for disabled repository", {
              action: action._tag,
              repoId,
            });
            return { status: "skipped" as const };
          }
          if (action._tag === "NotifyWorking") {
            const client = github.forInstallation(action.ref.installationId);
            const coordinates = { owner: action.ref.owner, repo: action.ref.repo };
            let resolvedBody: string | undefined = action.body;
            let ownerJob: "ReviewPullRequest" | "SummarizePullRequest" | "any" = "any";
            let eligible: boolean | undefined;
            let onDraft: boolean | undefined;
            if (action.pull !== undefined && action.trigger !== undefined) {
              const settings = yield* tenancy.effectiveSettings(
                action.ref.installationId,
                action.ref.repoId,
              );
              const repoConfig = yield* loadRepoConfig(
                client,
                coordinates,
                action.pull.base.ref,
                settings,
                "retry",
              );
              const plan = planPrStatus(action.pull, action.trigger, repoConfig);
              onDraft = repoConfig.reviews.onDraft;
              eligible = plan.willReview;
              if (Option.isNone(plan.workingBody)) {
                return { status: "skipped" as const, eligible };
              }
              resolvedBody = plan.workingBody.value;
              ownerJob = plan.owner === "summary" ? "SummarizePullRequest" : "ReviewPullRequest";
            }
            if (resolvedBody === undefined) {
              return { status: "skipped" as const };
            }
            const body = resolvedBody;
            if (ownerJob !== "SummarizePullRequest" && reviewStatusKey !== undefined) {
              const scope = { ...action.ref, number: action.number };
              const latest = yield* queue.withReviewLock(
                scope,
                Effect.gen(function* () {
                  if (yield* queue.isPullClosed(scope)) return { _tag: "Closed" as const };
                  const pull = yield* client.getPull(coordinates, action.number);
                  if (pull.state !== "open" || pull.merged)
                    return { _tag: "Closed" as const, pull };
                  if (pull.draft) {
                    const allowDraft =
                      onDraft ??
                      (yield* loadRepoConfig(
                        client,
                        coordinates,
                        pull.base.ref,
                        yield* tenancy.effectiveSettings(scope.installationId, scope.repoId),
                        "retry",
                      )).reviews.onDraft;
                    if (!allowDraft) return { _tag: "DraftExcluded" as const };
                  }
                  const posted = yield* Effect.result(
                    createReviewStatus(client, coordinates, action.number, body, reviewStatusKey),
                  );
                  return { _tag: "PostAttempt" as const, posted };
                }),
              );
              if (latest._tag === "Closed") {
                if (latest.pull !== undefined) {
                  yield* syncReviewState(queue, store, scope, client, latest.pull);
                }
                return { status: "skipped" as const, eligible: false };
              }
              if (latest._tag === "DraftExcluded") {
                return { status: "skipped" as const, eligible: false };
              }
              if (latest.posted._tag === "Failure") {
                yield* retryStatusCleanup(action.ref, action.number, reviewStatusKey);
                yield* Effect.logError("Action NotifyWorking failed", latest.posted.failure);
                return { status: "failed" as const, eligible };
              }
              return {
                status: "executed" as const,
                ownerJob,
                eligible,
                commentId: latest.posted.success.id,
              };
            }
            const posted = yield* Effect.result(
              upsertStatusComment(client, coordinates, action.number, body, context.botLogin),
            );
            if (posted._tag === "Failure") {
              yield* Effect.logError("Action NotifyWorking failed", posted.failure);
              return { status: "failed" as const, eligible };
            }
            return {
              status: "executed" as const,
              ownerJob,
              eligible,
              commentId: posted.success.id,
            };
          }
          if (action._tag === "Enqueue") {
            const { job, options } = action;
            if (job._tag === "ReviewPullRequest") {
              if (willReview === false) {
                return { status: "skipped" as const };
              }
              // A worker can retry a settings lookup without reserving an eligible event's key.
              if (willReview === undefined && isAutoPullTrigger(job.trigger)) {
                const inserted = yield* queue.enqueue(
                  { ...job, needsEligibilityCheck: true, statusKey: null },
                  { ...options, dedupeKey: `${options.dedupeKey}:unverified:${job.trigger}` },
                );
                return { status: inserted ? ("executed" as const) : ("deduplicated" as const) };
              }
              const keyed =
                reviewStatusKey === undefined ? job : { ...job, statusKey: reviewStatusKey };
              if (job.trigger === "synchronize") {
                // A push replaces the PR's earlier automatic reviews, waiting or running.
                const { inserted, superseded } = yield* queue.replaceReviews(keyed, options);
                return inserted
                  ? { status: "executed" as const, superseded }
                  : { status: "deduplicated" as const };
              }
              const inserted = yield* queue.enqueue(keyed, options);
              return { status: inserted ? ("executed" as const) : ("deduplicated" as const) };
            }
            yield* queue.enqueue(job, options);
            return { status: "executed" as const };
          }
          yield* Match.valueTags(action, {
            UpsertInstallation: ({ installation, repositories }) =>
              tenancy
                .upsertInstallation(installation)
                .pipe(Effect.andThen(tenancy.upsertRepositories(installation.id, repositories))),
            RemoveInstallation: ({ installationId }) => tenancy.removeInstallation(installationId),
            SuspendInstallation: ({ installationId, suspended }) =>
              tenancy.setSuspended(installationId, suspended),
            UpsertRepositories: ({ installationId, repositories }) =>
              tenancy.upsertRepositories(installationId, repositories),
            RemoveRepositories: ({ repoIds }) => tenancy.removeRepositories(repoIds),
            TrackPull: ({ ref, pull }) =>
              store.upsertPull(ref.installationId, ref.repoId, pull).pipe(Effect.asVoid),
            SetFindingStatus: ({ commentIds, status }) =>
              store.setStatusByComments(commentIds, status),
            React: ({ ref, commentId, kind, content }) =>
              github
                .forInstallation(ref.installationId)
                .addReaction({ owner: ref.owner, repo: ref.repo }, kind, commentId, content),
            Reply: ({ ref, number, body }) =>
              github
                .forInstallation(ref.installationId)
                .createIssueComment({ owner: ref.owner, repo: ref.repo }, number, body)
                .pipe(Effect.asVoid),
            Remember: (remember) => rememberRule(remember),
          });
          return { status: "executed" as const };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError(`Action ${action._tag} failed`, cause).pipe(
              Effect.as({ status: "failed" as const }),
            ),
          ),
        );

      /** Routes and executes an already verified and decoded event. */
      const processEvent = Effect.fn("Automations.process")(
        function* (event: WebhookEvent, eventName: string) {
          const actions = routeWebhook(event, context, help);
          const review = actions.find(
            (action) => action._tag === "Enqueue" && action.job._tag === "ReviewPullRequest",
          );
          const reviewStatusKey =
            review?._tag === "Enqueue" && actions.some((action) => action._tag === "NotifyWorking")
              ? randomUUID()
              : undefined;
          let notified:
            | {
                readonly ref: RepoRef;
                readonly number: number;
                readonly ownerJob: "ReviewPullRequest" | "SummarizePullRequest" | "any";
                readonly reviewStatusKey: string | undefined;
                readonly commentId: number;
              }
            | undefined;
          const enqueuedTags = new Set<string>();
          let enqueueFailed = false;
          let willReview: boolean | undefined;
          let reviewDeduplicated = false;
          let superseded:
            | { readonly headSha: string; readonly reviews: ReadonlyArray<SupersededReview> }
            | undefined;
          const pullEvent = event._tag === "PullRequest" ? event.payload.action : undefined;
          for (const action of actions) {
            if (
              action._tag === "TrackPull" &&
              (action.pull.merged ||
                action.pull.state === "closed" ||
                pullEvent === "reopened" ||
                pullEvent === "converted_to_draft")
            ) {
              const scope = { ...action.ref, number: action.pull.number };
              const client = github.forInstallation(scope.installationId);
              let cancelDraft = false;
              if (pullEvent === "converted_to_draft") {
                if (!(yield* tenancy.isRepositoryEnabled(scope.repoId))) continue;
                const settings = yield* tenancy.effectiveSettings(
                  scope.installationId,
                  scope.repoId,
                );
                const repoConfig = yield* loadRepoConfig(
                  client,
                  { owner: scope.owner, repo: scope.repo },
                  action.pull.base.ref,
                  settings,
                  "retry",
                );
                cancelDraft = !repoConfig.reviews.onDraft;
              }
              yield* syncReviewState(queue, store, scope, client, action.pull, { cancelDraft });
              continue;
            }
            const outcome = yield* execute(action, reviewStatusKey, willReview);
            if (action._tag === "NotifyWorking" && "eligible" in outcome) {
              willReview = outcome.eligible;
            }
            if (
              action._tag === "NotifyWorking" &&
              outcome.status === "executed" &&
              outcome.commentId !== undefined
            ) {
              const ownerJob = "ownerJob" in outcome ? outcome.ownerJob : "any";
              notified = {
                ref: action.ref,
                number: action.number,
                ownerJob,
                reviewStatusKey: ownerJob === "SummarizePullRequest" ? undefined : reviewStatusKey,
                commentId: outcome.commentId,
              };
            } else if (action._tag === "Enqueue") {
              if (outcome.status === "deduplicated") {
                reviewDeduplicated = true;
              } else if (outcome.status === "executed") {
                enqueuedTags.add(action.job._tag);
                if (
                  "superseded" in outcome &&
                  outcome.superseded.length > 0 &&
                  action.job._tag === "ReviewPullRequest" &&
                  action.job.headSha !== undefined
                ) {
                  superseded = { headSha: action.job.headSha, reviews: outcome.superseded };
                }
              } else if (outcome.status === "failed") {
                enqueueFailed = true;
              }
            }
          }
          const ownerEnqueued =
            notified !== undefined &&
            (notified.ownerJob === "any"
              ? enqueuedTags.size > 0
              : enqueuedTags.has(notified.ownerJob));
          if (notified !== undefined) {
            const client = github.forInstallation(notified.ref.installationId);
            const coordinates = { owner: notified.ref.owner, repo: notified.ref.repo };
            const ownerFailed = enqueueFailed && !ownerEnqueued;
            if (notified.reviewStatusKey !== undefined) {
              if (reviewDeduplicated || ownerFailed) {
                const deleted = yield* client
                  .deleteIssueComment(coordinates, notified.commentId)
                  .pipe(Effect.result);
                if (deleted._tag === "Failure" && !deleted.failure.isNotFound) {
                  yield* retryStatusCleanup(
                    notified.ref,
                    notified.number,
                    notified.reviewStatusKey,
                  );
                }
              } else if (superseded !== undefined) {
                // Tell the author their push stopped or restarted the earlier review.
                yield* editReviewStatus(
                  client,
                  coordinates,
                  notified.commentId,
                  renderSupersededStatus(superseded.headSha, superseded.reviews),
                  notified.reviewStatusKey,
                ).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("Could not update the review status comment", cause),
                  ),
                );
              }
            } else if (ownerFailed) {
              yield* clearStatusComment(client, coordinates, notified.number, context.botLogin);
            }
          }
          yield* Effect.logDebug("Webhook processed", {
            event: eventName,
            actions: actions.length,
          });
          return actions.map((action) => action._tag);
        },
        Effect.annotateLogs({ component: "webhooks" }),
      );

      const ingest = Effect.fn("Automations.ingest")(
        function* (delivery: Delivery) {
          if (
            !verifySignature(
              Redacted.value(config.github.webhookSecret),
              delivery.body,
              delivery.signature,
            )
          ) {
            return yield* new WebhookError({ message: "Invalid webhook signature" });
          }
          const payload = yield* Effect.try({
            try: (): unknown => JSON.parse(delivery.body),
            catch: () => new WebhookError({ message: "Webhook body is not JSON" }),
          });
          const event = yield* decodeWebhook(delivery.event, payload);
          if (Option.isNone(event)) {
            return [];
          }
          return yield* processEvent(event.value, delivery.event);
        },
        Effect.annotateLogs({ component: "webhooks" }),
      );

      const replay = (event: WebhookEvent) => processEvent(event, `replay:${event._tag}`);

      return Automations.of({ ingest, replay });
    }),
  );
}
