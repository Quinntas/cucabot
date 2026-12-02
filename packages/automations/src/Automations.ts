import { helpText } from "@cucabot/commands";
import { AppConfig, botLogin, defaultRepoConfig, resolveRepoConfig } from "@cucabot/config";
import { decodeWebhook, GitHubApp, verifySignature, WebhookError } from "@cucabot/github";
import { JobQueue } from "@cucabot/jobs";
import { ReviewStore } from "@cucabot/review";
import { Tenancy } from "@cucabot/tenancy";
import { Context, Effect, Layer, Match, Option, Redacted } from "effect";
import { type Action, type RepoRef, routeWebhook } from "./route.ts";
import { clearStatusComment, planPrStatus, upsertStatusComment } from "./status.ts";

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

export class Automations extends Context.Service<
  Automations,
  {
    /** Verifies, decodes, routes and executes a GitHub webhook delivery. */
    ingest(delivery: Delivery): Effect.Effect<ReadonlyArray<Action["_tag"]>, WebhookError>;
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
      const context = { appSlug: config.github.appSlug, botLogin: botLogin(config) };
      const help = helpText(config.github.appSlug);

      const execute = (action: Action) =>
        Effect.gen(function* () {
          const repoId = repoIdOf(action);
          if (repoId !== undefined && !(yield* tenancy.isRepositoryEnabled(repoId))) {
            yield* Effect.logDebug("Skipping action for disabled repository", {
              action: action._tag,
              repoId,
            });
            return "skipped" as const;
          }
          if (action._tag === "NotifyWorking") {
            let resolvedBody: string | undefined = action.body;
            if (action.pull !== undefined && action.trigger !== undefined) {
              const settings = yield* tenancy.effectiveSettings(
                action.ref.installationId,
                action.ref.repoId,
              );
              const repoConfig = yield* resolveRepoConfig([
                defaultRepoConfig,
                settings.defaults,
              ]).pipe(Effect.orElseSucceed(() => defaultRepoConfig));
              const plan = planPrStatus(action.pull, action.trigger, repoConfig);
              if (Option.isNone(plan.workingBody)) {
                return "skipped" as const;
              }
              resolvedBody = plan.workingBody.value;
            }
            if (resolvedBody === undefined) {
              return "skipped" as const;
            }
            yield* upsertStatusComment(
              github.forInstallation(action.ref.installationId),
              { owner: action.ref.owner, repo: action.ref.repo },
              action.number,
              resolvedBody,
              context.botLogin,
            );
            return "executed" as const;
          }
          yield* Match.valueTags(action, {
            Enqueue: ({ job, options }) => queue.enqueue(job, options),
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
          });
          return "executed" as const;
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError(`Action ${action._tag} failed`, cause).pipe(
              Effect.as("failed" as const),
            ),
          ),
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
          const actions = routeWebhook(event.value, context, help);
          let notified: { readonly ref: RepoRef; readonly number: number } | undefined;
          let enqueuedAny = false;
          let enqueueFailed = false;
          for (const action of actions) {
            const outcome = yield* execute(action);
            if (action._tag === "NotifyWorking" && outcome === "executed") {
              notified = { ref: action.ref, number: action.number };
            } else if (action._tag === "Enqueue") {
              if (outcome === "executed") {
                enqueuedAny = true;
              } else if (outcome === "failed") {
                enqueueFailed = true;
              }
            }
          }
          if (enqueueFailed && !enqueuedAny && notified !== undefined) {
            yield* clearStatusComment(
              github.forInstallation(notified.ref.installationId),
              { owner: notified.ref.owner, repo: notified.ref.repo },
              notified.number,
              context.botLogin,
            );
          }
          yield* Effect.logDebug("Webhook processed", {
            event: delivery.event,
            actions: actions.length,
          });
          return actions.map((action) => action._tag);
        },
        Effect.annotateLogs({ component: "webhooks" }),
      );

      return Automations.of({ ingest });
    }),
  );
}
