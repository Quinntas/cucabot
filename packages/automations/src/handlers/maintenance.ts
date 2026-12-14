import { bundleDependencies } from "@cucabot/agents";
import { botLogin, resolveRepoConfig } from "@cucabot/config";
import { digestText } from "@cucabot/insights";
import { type JobOf } from "@cucabot/jobs";
import { readLlmUsage } from "@cucabot/llm";
import { CODEOWNERS_PATHS, ownersOf, parseCodeOwners, settleAtMerge } from "@cucabot/review";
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
          const missed = entries[0] !== undefined && !entries[0].isBot;
          if (missed && !config.memory.learnFromMissed) {
            return {
              status: "skipped",
              summary: "learning from missed issues is off",
            } satisfies RunReport;
          }
          // Code owners of the file carry more weight when they teach a rule.
          const codeOwners = yield* Effect.forEach(CODEOWNERS_PATHS, (path) =>
            context.client
              .getFileContent(context.coordinates, path, repository.default_branch)
              .pipe(Effect.orElseSucceed(() => Option.none<string>())),
          ).pipe(Effect.map((contents) => Option.firstSomeOf(contents)));
          const owners = Option.match(codeOwners, {
            onNone: () => new Set<string>(),
            onSome: (content) =>
              new Set(
                ownersOf(parseCodeOwners(content), root?.path ?? "").map((owner) =>
                  owner.toLowerCase(),
                ),
              ),
          });
          const ownerTaught = entries.some(
            (entry) => !entry.isBot && owners.has(entry.author.toLowerCase()),
          );
          const llm = yield* llmFor(job.installationId, "fast", config, job.repoId);
          const learned = yield* memories.learnFromThread({
            installationId: job.installationId,
            repoId: job.repoId,
            source: `${job.owner}/${job.repo}#${job.number}`,
            path: root?.path ?? "",
            diffHunk: root?.diff_hunk ?? "",
            comments: entries,
            llm,
            missed,
            weight: ownerTaught ? config.memory.codeOwnerWeight : 1,
            requireApproval: config.memory.requireApproval,
          });
          return {
            summary: `${learned} memories learned or reinforced from resolved thread`,
            model: llm.model,
          } satisfies RunReport;
        }

        const key = { repoId: job.repoId, number: job.number };
        const before = yield* store.findingsFor(key);
        // Final resolution check: was each still-open finding fixed before merge?
        const settlement = yield* Effect.gen(function* () {
          if (!before.some((finding) => finding.status === "open")) {
            return { fixed: 0, unaddressed: 0 };
          }
          const pull = yield* context.client.getPull(context.coordinates, job.number);
          if (!pull.merged) {
            return { fixed: 0, unaddressed: 0 };
          }
          const llm = yield* llmFor(job.installationId, "fast", config, job.repoId);
          const settled = yield* settleAtMerge({
            client: context.client,
            coordinates: context.coordinates,
            llm,
            title: pull.title,
            headSha: pull.head.sha,
            findings: before,
          });
          const fixed = yield* store.markFixed(settled.fixed.map((finding) => finding.id));
          yield* memories.reinforce(job.installationId, job.repoId, fixed).pipe(Effect.ignore);
          const unaddressed = yield* store.markUnaddressed(
            settled.unaddressed.map((finding) => finding.id),
          );
          return { fixed: fixed.length, unaddressed };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Merge-time resolution check failed", cause).pipe(
              Effect.as({ fixed: 0, unaddressed: 0 }),
            ),
          ),
        );
        const prFindings =
          settlement.fixed + settlement.unaddressed === 0 ? before : yield* store.findingsFor(key);
        const dismissedSignals = prFindings.filter((finding) => finding.status === "dismissed");
        if (dismissedSignals.length > 0) {
          yield* memories
            .weaken(job.installationId, job.repoId, dismissedSignals)
            .pipe(Effect.ignore);
        }
        const acted = prFindings.filter(
          (finding) => finding.status === "fixed" || finding.status === "resolved",
        );
        const dismissed = prFindings.filter((finding) => finding.status === "dismissed");
        if (acted.length === 0 && dismissed.length === 0) {
          return {
            status: "skipped",
            summary: "no acted-on or dismissed feedback",
            details: { resolution: settlement },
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
                requireApproval: config.memory.requireApproval,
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
                requireApproval: config.memory.requireApproval,
              });
        const learned = learnedPos + learnedNeg;
        return {
          summary: `${learned} memories learned or reinforced; ${settlement.fixed} fixed and ${settlement.unaddressed} unaddressed at merge`,
          model: llm.model,
          details: { usage: readLlmUsage(llm), resolution: settlement },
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
