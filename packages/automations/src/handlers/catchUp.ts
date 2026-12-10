import type { PullRequest, Repository } from "@cucabot/github";
import type { JobOf } from "@cucabot/jobs";
import { storedFindingDetail } from "@cucabot/review";
import { Clock, Effect } from "effect";
import { Automations } from "../Automations.ts";
import { planReconcile } from "../reconcile.ts";
import { checkGate, makeHandlerContext, type RunReport } from "./shared.ts";

const pullEvent = (
  action: string,
  pull: PullRequest,
  repository: Repository,
  installationId: number,
) =>
  ({
    _tag: "PullRequest",
    payload: {
      action,
      number: pull.number,
      pull_request: pull,
      repository,
      installation: { id: installationId },
      sender: pull.user,
    },
  }) as const;

/** Dry-run reviews from the dashboard, and catching up on missed webhook deliveries. */
export const makeCatchUpHandlers = Effect.gen(function* () {
  const {
    github,
    tenancy,
    entitlements,
    reviewer,
    store,
    repoContext,
    llmFor,
    recorded,
    planSkipReport,
  } = yield* makeHandlerContext;
  const automations = yield* Automations;

  /**
   * Reviews a pull request the way a real review would (same config, guidelines,
   * memory, and code graph) but posts nothing to GitHub. The findings are saved on
   * the run, so the dashboard shows them as a review report.
   */
  const DryRunReview = (job: JobOf<"DryRunReview">) =>
    recorded(
      "review",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        if (!context.enabled) {
          return { status: "skipped", summary: "repository disabled" } satisfies RunReport;
        }
        const gate = yield* checkGate(entitlements.checkQuota(job.installationId, "reviews"));
        if (gate._tag === "Some") {
          return planSkipReport(gate.value);
        }
        const pull = yield* context.client.getPull(context.coordinates, job.number);
        const config = yield* entitlements.clampReviewConfig(
          job.installationId,
          yield* context.config(pull.base.ref),
        );
        const llm = yield* llmFor(job.installationId, "review", config, job.repoId);
        const files = yield* reviewer.changedFiles(context.client, context.coordinates, job.number);
        const outcome = yield* reviewer.reviewLocalDiff({
          installationId: job.installationId,
          repoId: job.repoId,
          files,
          fileContents: new Map(),
          fallbackReadFile: (path) =>
            context.client.getFileContent(context.coordinates, path, pull.head.sha),
          title: pull.title,
          description: pull.body ?? "",
          config,
          llm,
        });
        return {
          summary: `Dry run ${outcome.verdict}: ${outcome.findings.length} finding(s), nothing posted`,
          model: outcome.model,
          details: {
            source: "dry_run",
            title: pull.title,
            author: pull.user.login,
            headSha: pull.head.sha,
            headRef: pull.head.ref,
            baseRef: pull.base.ref,
            verdict: outcome.verdict,
            incremental: false,
            sensitivity: config.reviews.sensitivity,
            reviewedFiles: outcome.reviewedFiles,
            filePaths: files.map((file) => file.path),
            omittedFiles: outcome.omittedFiles,
            additions: files.reduce((sum, file) => sum + file.additions, 0),
            deletions: files.reduce((sum, file) => sum + file.deletions, 0),
            fixed: 0,
            resolvedTitles: [],
            guidelinesApplied: outcome.guidelinesApplied,
            memoriesApplied: outcome.memoriesApplied,
            usage: outcome.usage,
            secrets: outcome.secrets,
            findings: outcome.findings.map((finding) => storedFindingDetail(finding)),
            ...(job.requestedBy === undefined ? {} : { requestedBy: job.requestedBy }),
          },
        } satisfies RunReport;
      }),
    );

  /**
   * Compares each enabled repository's open pull requests on GitHub with what the
   * server tracks, and replays the deliveries it missed (opened, pushed, closed)
   * through normal webhook routing, so dedupe keys and settings apply as usual.
   */
  const ReconcileOpenPulls = (job: JobOf<"ReconcileOpenPulls">) =>
    Effect.gen(function* () {
      const client = github.forInstallation(job.installationId);
      const repositories = (yield* tenancy.listRepositories(job.installationId)).filter(
        (repository) => repository.enabled,
      );
      const replayed = yield* Effect.forEach(
        repositories,
        (stored) =>
          Effect.gen(function* () {
            const coordinates = { owner: stored.owner, repo: stored.name };
            // Tracked rows first: a push that lands in between then only looks newer
            // on GitHub (replayed once, deduped), never older than what we stored.
            const tracked = yield* store.openPulls(stored.id);
            const repository = yield* client.getRepository(coordinates);
            const open = yield* client.listOpenPulls(coordinates);
            const steps = planReconcile({ open, tracked, now: yield* Clock.currentTimeMillis });
            yield* Effect.forEach(
              steps,
              (step) =>
                step.action === "closed"
                  ? // The open list is capped, so confirm the PR really closed first.
                    client
                      .getPull(coordinates, step.number)
                      .pipe(
                        Effect.flatMap((pull) =>
                          pull.state === "open"
                            ? Effect.void
                            : automations.replay(
                                pullEvent("closed", pull, repository, job.installationId),
                              ),
                        ),
                      )
                  : automations.replay(
                      pullEvent(step.action, step.pull, repository, job.installationId),
                    ),
              { discard: true },
            );
            if (steps.length > 0) {
              yield* Effect.logInfo("Replayed missed pull request events", {
                repository: `${stored.owner}/${stored.name}`,
                events: steps.map((step) =>
                  step.action === "closed"
                    ? `closed #${step.number}`
                    : `${step.action} #${step.pull.number}`,
                ),
              });
            }
            return steps.length;
          }).pipe(
            Effect.catchTag("GitHubError", (error) =>
              Effect.logWarning(
                `Cannot reconcile ${stored.owner}/${stored.name}: ${error.message}`,
              ).pipe(Effect.as(0)),
            ),
          ),
        { concurrency: 2 },
      );
      yield* Effect.logDebug("Reconciled open pull requests", {
        installationId: job.installationId,
        replayed: replayed.reduce((sum, count) => sum + count, 0),
      });
    });

  return { DryRunReview, ReconcileOpenPulls };
});
