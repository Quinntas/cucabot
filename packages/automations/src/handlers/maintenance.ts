import { bundleDependencies } from "@cucabot/agents";
import { botLogin, resolveRepoConfig } from "@cucabot/config";
import { digestText } from "@cucabot/insights";
import { type JobOf } from "@cucabot/jobs";
import { readLlmUsage } from "@cucabot/llm";
import { Effect, Option } from "effect";

import { type RunReport, checkGate, makeHandlerContext } from "./shared.ts";

/** Memory, dependency bundles, shared rules, and digests. */
export const makeMaintenanceHandlers = Effect.gen(function* () {
  const {
    appConfig,
    github,
    checkout,
    tenancy,
    entitlements,
    store,
    guidelines,
    memories,
    integrations,
    insights,
    repoContext,
    llmFor,
    recorded,
    planSkipReport,
  } = yield* makeHandlerContext;

  const ExtractMemories = (job: JobOf<"ExtractMemories">) =>
    recorded(
      "memory",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        if (!context.enabled) {
          return { status: "skipped", summary: "repository disabled" } satisfies RunReport;
        }
        const repository = yield* context.client.getRepository(context.coordinates);
        const config = yield* context.config(repository.default_branch);

        if (job.threadCommentIds !== undefined && job.threadCommentIds.length > 0) {
          const wanted = new Set(job.threadCommentIds);
          const allComments = yield* context.client.listReviewComments(
            context.coordinates,
            job.number,
          );
          const threadComments = allComments
            .filter((item) => wanted.has(item.id))
            .toSorted((left, right) => left.id - right.id);
          const ownLogin = botLogin(appConfig);
          const entries = threadComments.map((item) => ({
            author: item.user?.login ?? "unknown",
            isBot: item.user?.type === "Bot" || item.user?.login === ownLogin,
            body: item.body,
          }));
          if (!entries.some((entry) => !entry.isBot && entry.body.trim() !== "")) {
            return {
              status: "skipped",
              summary: "no developer replies in resolved thread",
            } satisfies RunReport;
          }
          const root = threadComments[0];
          const llm = yield* llmFor(job.installationId, "fast", config, job.repoId);
          const learned = yield* memories.learnFromThread({
            installationId: job.installationId,
            repoId: job.repoId,
            source: `${job.owner}/${job.repo}#${job.number}`,
            path: root?.path ?? "",
            diffHunk: root?.diff_hunk ?? "",
            comments: entries,
            llm,
          });
          return {
            summary: `${learned} memories learned or reinforced from resolved thread`,
            model: llm.model,
          } satisfies RunReport;
        }

        const prFindings = yield* store.findingsFor({ repoId: job.repoId, number: job.number });
        const acted = prFindings.filter(
          (finding) => finding.status === "fixed" || finding.status === "resolved",
        );
        const dismissed = prFindings.filter((finding) => finding.status === "dismissed");
        if (acted.length === 0 && dismissed.length === 0) {
          return {
            status: "skipped",
            summary: "no acted-on or dismissed feedback",
          } satisfies RunReport;
        }
        const llm = yield* llmFor(job.installationId, "fast", config, job.repoId);
        const source = `${job.owner}/${job.repo}#${job.number}`;
        const toActed = (finding: (typeof prFindings)[number]) => ({
          path: finding.path,
          category: finding.category,
          severity: finding.severity,
          title: finding.title,
          body: finding.body,
        });
        const learnedPos =
          acted.length === 0
            ? 0
            : yield* memories.learn({
                installationId: job.installationId,
                repoId: job.repoId,
                source,
                findings: acted.map(toActed),
                llm,
              });
        const learnedNeg =
          dismissed.length === 0 || memories.learnFromDismissed === undefined
            ? 0
            : yield* memories.learnFromDismissed({
                installationId: job.installationId,
                repoId: job.repoId,
                source,
                findings: dismissed.map(toActed),
                llm,
              });
        const learned = learnedPos + learnedNeg;
        return {
          summary: `${learned} memories learned or reinforced`,
          model: llm.model,
          details: { usage: readLlmUsage(llm) },
        } satisfies RunReport;
      }),
    );

  const BundleDependencies = (job: JobOf<"BundleDependencies">) =>
    Effect.gen(function* () {
      const context = yield* repoContext(job);
      if (!context.enabled) {
        return;
      }
      const repository = yield* context.client.getRepository(context.coordinates);
      const config = yield* context.config(repository.default_branch);
      if (!config.agents.dependencyBundler) {
        return;
      }
      yield* recorded(
        "dependency_bundle",
        job,
        Effect.gen(function* () {
          const gate = yield* checkGate(
            entitlements
              .requireFeature(job.installationId, "dependencyBundler")
              .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
          );
          if (Option.isSome(gate)) {
            return planSkipReport(gate.value);
          }
          const llm = yield* llmFor(job.installationId, "fast", config, job.repoId);
          const outcome = yield* bundleDependencies({
            checkout,
            target: { installationId: job.installationId, owner: job.owner, repo: job.repo },
            client: context.client,
            coordinates: context.coordinates,
            defaultBranch: repository.default_branch,
            llm,
          });
          return outcome._tag === "Skipped"
            ? ({ status: "skipped", summary: outcome.reason } satisfies RunReport)
            : ({
                summary: `bundled ${outcome.merged.length} PRs into #${outcome.pullNumber ?? "?"}`,
                details: { merged: outcome.merged, conflicts: outcome.conflicts },
              } satisfies RunReport);
        }),
      );
    });

  const SyncSharedRules = (job: JobOf<"SyncSharedRules">) =>
    Effect.gen(function* () {
      const settings = yield* tenancy.settings(job.installationId);
      if (settings.sharedRules === undefined) {
        return;
      }
      const allowed = yield* entitlements.hasFeature(job.installationId, "sharedRules");
      if (!allowed) {
        yield* Effect.logInfo(
          `Skipping shared rules sync for installation ${job.installationId} (plan feature locked)`,
        );
        return;
      }
      const result = yield* guidelines.syncSharedRules({
        client: github.forInstallation(job.installationId),
        installationId: job.installationId,
        repo: settings.sharedRules.repo,
        ...(settings.sharedRules.branch === undefined
          ? {}
          : { branch: settings.sharedRules.branch }),
        ...(settings.sharedRules.root === undefined ? {} : { root: settings.sharedRules.root }),
      });
      yield* Effect.logInfo(
        `Shared rules mapped: ${result.mapped}, skipped: ${result.skipped.length}`,
      );
    });

  const MaintainMemories = (job: JobOf<"MaintainMemories">) =>
    memories.maintain(job.installationId).pipe(
      Effect.tap((result) => Effect.logInfo("Memory maintenance", result)),
      Effect.asVoid,
    );

  const SendDigest = (job: JobOf<"SendDigest">) =>
    recorded(
      "digest",
      job,
      Effect.gen(function* () {
        const installation = yield* tenancy.getInstallation(job.installationId);
        if (Option.isNone(installation)) {
          return { status: "skipped", summary: "installation not found" } satisfies RunReport;
        }
        const settings = yield* tenancy.settings(job.installationId);
        const defaults = yield* resolveRepoConfig([settings.defaults ?? {}]);
        if (!defaults.integrations.slackDigest) {
          return { status: "skipped", summary: "slack digest disabled" } satisfies RunReport;
        }
        const gate = yield* checkGate(
          entitlements
            .requireFeature(job.installationId, "slackDigest")
            .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
        );
        if (Option.isSome(gate)) {
          return planSkipReport(gate.value);
        }
        const data = yield* insights.overview(job.installationId, 7);
        const delivered = yield* integrations.postSlack(
          job.installationId,
          digestText(installation.value.accountLogin, data),
        );
        return delivered
          ? ({ summary: "digest delivered" } satisfies RunReport)
          : ({ status: "skipped", summary: "slack not configured" } satisfies RunReport);
      }),
    );

  return { ExtractMemories, BundleDependencies, SyncSharedRules, MaintainMemories, SendDigest };
});
