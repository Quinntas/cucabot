import { answerQuestion, applyReviewFix, fixCi, generateReleaseNotes } from "@cucabot/agents";
import { emptyContext, renderContext } from "@cucabot/code-graph";
import { hasMarker, renderNumberedDiff } from "@cucabot/github";
import { type JobOf } from "@cucabot/jobs";
import { readLlmUsage } from "@cucabot/llm";
import { renderMemories } from "@cucabot/memory";
import { generateSummary, renderSummary } from "@cucabot/review";
import { renderComplianceReport, runComplianceScan } from "@cucabot/security";
import { Effect, Option } from "effect";
import { syncReviewState } from "../cleanupReview.ts";
import {
  clearStatusComment,
  planPrStatus,
  renderWorkingStatus,
  upsertStatusComment,
} from "../status.ts";

import {
  type RunReport,
  truncateDiff,
  checkGate,
  reportNonRetryableStatus,
  makeHandlerContext,
  trackRunLlm,
} from "./shared.ts";

/** Per-PR agents: summaries, Q&A, review fixes, release notes, compliance, and CI fixes. */
export const makePullAgentHandlers = Effect.gen(function* () {
  const {
    appConfig,
    ownBotLogin,
    entitlements,
    reviewer,
    store,
    graph,
    memories,
    integrations,
    queue,
    repoContext,
    llmFor,
    recorded,
    formatPlanNotice,
    planSkipReport,
  } = yield* makeHandlerContext;

  const SummarizePullRequest = (job: JobOf<"SummarizePullRequest">) =>
    Effect.gen(function* () {
      const context = yield* repoContext(job);
      if (!context.enabled) {
        return;
      }
      const pull = yield* context.client.getPull(context.coordinates, job.number);
      const config = yield* context.config(pull.base.ref);
      const ownsStatus = job.manual || planPrStatus(pull, "opened", config).owner !== "review";
      if (!job.manual && !config.summary.auto) {
        if (ownsStatus) {
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
        }
        return;
      }
      const gate = yield* checkGate(entitlements.checkQuota(job.installationId, "agentRuns"));
      if (Option.isSome(gate)) {
        const skipped = gate.value;
        return yield* recorded(
          "summary",
          job,
          Effect.gen(function* () {
            if (job.manual) {
              yield* context.client
                .createIssueComment(context.coordinates, job.number, formatPlanNotice(skipped))
                .pipe(Effect.ignore);
            }
            if (ownsStatus) {
              yield* clearStatusComment(
                context.client,
                context.coordinates,
                job.number,
                ownBotLogin,
              );
            }
            return planSkipReport(skipped);
          }),
        );
      }
      // Like the review, resolve the model before the run starts: with no model
      // available there is no summary run to record, only the status notice.
      const llm = yield* llmFor(job.installationId, "fast", config, job.repoId).pipe(
        ownsStatus
          ? reportNonRetryableStatus(
              context.client,
              context.coordinates,
              job.number,
              "generate a summary",
              ownBotLogin,
            )
          : (effect) => effect,
      );
      yield* recorded(
        "summary",
        job,
        Effect.gen(function* () {
          yield* trackRunLlm(llm);
          const files = yield* reviewer.changedFiles(
            context.client,
            context.coordinates,
            job.number,
          );
          const readHeadFile = (path: string) =>
            context.client.getFileContent(context.coordinates, path, pull.head.sha);
          const structured =
            reviewer.structuredContextFor !== undefined
              ? yield* reviewer
                  .structuredContextFor(job.repoId, files, readHeadFile, config)
                  .pipe(Effect.catchTag("GitHubError", () => Effect.succeed(emptyContext)))
              : emptyContext;
          const graphContext =
            reviewer.structuredContextFor !== undefined
              ? renderContext(structured)
              : yield* reviewer.contextFor(job.repoId, files, readHeadFile, config);
          const summary = yield* generateSummary(llm, {
            title: pull.title,
            description: pull.body ?? "",
            files,
            context: graphContext,
          });
          const body = renderSummary(summary, config.summary.level, files, {
            headSha: pull.head.sha,
            repoUrl: `https://github.com/${context.coordinates.owner}/${context.coordinates.repo}`,
            appSlug: appConfig.github.appSlug,
            relatedTests: structured.tests,
          });
          const key = { repoId: job.repoId, number: job.number };
          const row = yield* store.getPull(key);
          const known = Option.flatMap(row, (value) =>
            Option.fromNullishOr(value.summaryCommentId),
          );
          const existing = Option.isSome(known)
            ? known
            : Option.map(
                Option.fromNullishOr(
                  (yield* context.client.listIssueComments(context.coordinates, job.number)).find(
                    (comment) => hasMarker("summary", comment.body),
                  ),
                ),
                (comment) => comment.id,
              );
          const comment = Option.isSome(existing)
            ? yield* context.client.updateIssueComment(context.coordinates, existing.value, body)
            : yield* context.client.createIssueComment(context.coordinates, job.number, body);
          if (pull.state !== "open" || pull.merged) {
            yield* syncReviewState(queue, store, job, context.client, pull);
          } else {
            yield* store.upsertPull(job.installationId, job.repoId, pull);
          }
          yield* store.setSummaryComment(key, comment.id);
          if (ownsStatus) {
            yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          }
          if (
            config.integrations.notionSync &&
            (yield* entitlements.hasFeature(job.installationId, "notionIntegration"))
          ) {
            yield* integrations.syncNotionSummary(
              job.installationId,
              {
                repoFullName: `${job.owner}/${job.repo}`,
                prNumber: job.number,
                prTitle: pull.title,
                prUrl: pull.html_url,
                overview: summary.overview,
              },
              job.repoId,
            );
          }
          return {
            summary: "summary posted",
            model: llm.model,
            details: { usage: readLlmUsage(llm) },
          } satisfies RunReport;
        }),
      );
    });

  const AnswerQuestion = (job: JobOf<"AnswerQuestion">) =>
    Effect.gen(function* () {
      const context = yield* repoContext(job);
      const pull = yield* context.client.getPull(context.coordinates, job.number);
      const config = yield* context.config(pull.base.ref);

      if (job.followUp === true) {
        if (!context.enabled || !config.reviews.replyToThreads) {
          return;
        }
        const allowAutoReply = yield* entitlements.hasFeature(
          job.installationId,
          "threadAutoReply",
        );
        if (!allowAutoReply) {
          return;
        }
        const reviewComments = yield* context.client.listReviewComments(
          context.coordinates,
          job.number,
        );
        const current = reviewComments.find((item) => item.id === job.commentId);
        const rootId = current?.in_reply_to_id ?? current?.id;
        const root = reviewComments.find((item) => item.id === rootId);
        const isOwnThread =
          root !== undefined &&
          (hasMarker("finding", root.body) || root.user?.login === ownBotLogin);
        if (!isOwnThread) {
          return;
        }
        yield* context.client
          .addReaction(context.coordinates, "review", job.commentId, "eyes")
          .pipe(Effect.ignore);
        yield* upsertStatusComment(
          context.client,
          context.coordinates,
          job.number,
          renderWorkingStatus("answer"),
          ownBotLogin,
        ).pipe(Effect.ignore);
      }

      yield* recorded(
        "answer",
        job,
        Effect.gen(function* () {
          const gate = yield* checkGate(entitlements.checkQuota(job.installationId, "agentRuns"));
          if (Option.isSome(gate)) {
            if (job.followUp !== true) {
              const notice = formatPlanNotice(gate.value);
              yield* (
                job.commentKind === "review"
                  ? context.client.replyToReviewComment(
                      context.coordinates,
                      job.number,
                      job.commentId,
                      notice,
                    )
                  : context.client.createIssueComment(context.coordinates, job.number, notice)
              ).pipe(Effect.ignore);
            }
            yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
            return planSkipReport(gate.value);
          }
          const llm = yield* llmFor(job.installationId, "review", config, job.repoId).pipe(
            reportNonRetryableStatus(
              context.client,
              context.coordinates,
              job.number,
              "answer your question",
              ownBotLogin,
            ),
          );
          const files = yield* reviewer.changedFiles(
            context.client,
            context.coordinates,
            job.number,
          );
          const readFile = (path: string) =>
            context.client.getFileContent(context.coordinates, path, pull.head.sha);
          const graphContext = yield* reviewer.contextFor(job.repoId, files, readFile, config);
          const learned = yield* memories.relevant(
            job.installationId,
            job.repoId,
            files.map((file) => file.path),
            job.question,
            8,
          );
          yield* answerQuestion({
            client: context.client,
            coordinates: context.coordinates,
            number: job.number,
            commentId: job.commentId,
            commentKind: job.commentKind,
            question: job.question,
            author: job.author,
            files,
            context: graphContext,
            memories: renderMemories(learned),
            llm,
          });
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return { summary: "answered question", model: llm.model } satisfies RunReport;
        }),
      );
    });

  const ApplyReviewFix = (job: JobOf<"ApplyReviewFix">) =>
    recorded(
      "review_fix",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        const pull = yield* context.client.getPull(context.coordinates, job.number);
        const config = yield* context.config(pull.base.ref);
        const gate = yield* checkGate(
          entitlements
            .requireFeature(job.installationId, "reviewFixer")
            .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
        );
        if (Option.isSome(gate)) {
          yield* context.client
            .replyToReviewComment(
              context.coordinates,
              job.number,
              job.commentId,
              formatPlanNotice(gate.value),
            )
            .pipe(Effect.ignore);
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return planSkipReport(gate.value);
        }
        if (!config.agents.reviewFixer) {
          yield* context.client.replyToReviewComment(
            context.coordinates,
            job.number,
            job.commentId,
            "The review fixer is disabled for this repository (`agents.reviewFixer`).",
          );
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return { status: "skipped", summary: "review fixer disabled" } satisfies RunReport;
        }
        const llm = yield* llmFor(job.installationId, "review", config, job.repoId).pipe(
          reportNonRetryableStatus(
            context.client,
            context.coordinates,
            job.number,
            "apply a fix",
            ownBotLogin,
          ),
        );
        const outcome = yield* applyReviewFix({
          client: context.client,
          coordinates: context.coordinates,
          number: job.number,
          commentId: job.commentId,
          instruction: job.instruction,
          author: job.author,
          llm,
          context: "",
          loadContext: (targetPath, headSha) =>
            Effect.gen(function* () {
              const allFiles = yield* reviewer
                .changedFiles(context.client, context.coordinates, job.number)
                .pipe(Effect.orElseSucceed(() => []));
              const targetFiles = allFiles.filter((file) => file.path === targetPath);
              if (targetFiles.length === 0) {
                return { context: "", allowedAdditionalPaths: new Set<string>() };
              }
              const readFile = (path: string) =>
                context.client.getFileContent(context.coordinates, path, headSha);
              if (reviewer.structuredContextFor !== undefined) {
                const structured = yield* reviewer
                  .structuredContextFor(job.repoId, targetFiles, readFile, config)
                  .pipe(
                    Effect.orElseSucceed(() => ({
                      changedSymbols: [],
                      items: [],
                      dependents: [],
                      tests: [],
                    })),
                  );
                return {
                  context: renderContext(structured),
                  allowedAdditionalPaths: new Set(
                    structured.items.map((item) => item.path).filter((path) => path !== targetPath),
                  ),
                };
              }
              const rendered = yield* reviewer
                .contextFor(job.repoId, targetFiles, readFile, config)
                .pipe(Effect.orElseSucceed(() => ""));
              return { context: rendered, allowedAdditionalPaths: new Set<string>() };
            }),
          checkSyntax: (path, content) =>
            graph.checkSyntax?.(path, content) ?? Effect.succeed(true),
        });
        yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
        return {
          status: outcome._tag === "Committed" ? "succeeded" : "skipped",
          summary: outcome._tag === "Committed" ? `committed ${outcome.sha}` : outcome.reason,
          model: llm.model,
          details: { usage: readLlmUsage(llm) },
        } satisfies RunReport;
      }),
    );

  const GenerateReleaseNotes = (job: JobOf<"GenerateReleaseNotes">) =>
    recorded(
      "release_notes",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        const gate = yield* checkGate(
          entitlements
            .requireFeature(job.installationId, "releaseNotes")
            .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
        );
        if (Option.isSome(gate)) {
          yield* context.client
            .createIssueComment(context.coordinates, job.number, formatPlanNotice(gate.value))
            .pipe(Effect.ignore);
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return planSkipReport(gate.value);
        }
        const pull = yield* context.client.getPull(context.coordinates, job.number);
        const config = yield* context.config(pull.base.ref);
        const llm = yield* llmFor(job.installationId, "fast", config, job.repoId).pipe(
          reportNonRetryableStatus(
            context.client,
            context.coordinates,
            job.number,
            "draft release notes",
            ownBotLogin,
          ),
        );
        yield* generateReleaseNotes({
          client: context.client,
          coordinates: context.coordinates,
          number: job.number,
          llm,
        });
        yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
        return { summary: "release notes posted", model: llm.model } satisfies RunReport;
      }),
    );

  const RunComplianceScan = (job: JobOf<"RunComplianceScan">) =>
    recorded(
      "compliance",
      job,
      Effect.gen(function* () {
        const context = yield* repoContext(job);
        const gate = yield* checkGate(
          entitlements
            .requireFeature(job.installationId, "complianceScan")
            .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
        );
        if (Option.isSome(gate)) {
          yield* context.client
            .createIssueComment(context.coordinates, job.number, formatPlanNotice(gate.value))
            .pipe(Effect.ignore);
          yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
          return planSkipReport(gate.value);
        }
        const pull = yield* context.client.getPull(context.coordinates, job.number);
        const config = yield* context.config(pull.base.ref);
        const llm = yield* llmFor(job.installationId, "review", config, job.repoId).pipe(
          reportNonRetryableStatus(
            context.client,
            context.coordinates,
            job.number,
            "run a compliance scan",
            ownBotLogin,
          ),
        );
        const files = yield* reviewer.changedFiles(context.client, context.coordinates, job.number);
        const graphContext = yield* reviewer.contextFor(
          job.repoId,
          files,
          (path) => context.client.getFileContent(context.coordinates, path, pull.head.sha),
          config,
        );
        const report = yield* runComplianceScan(
          llm,
          truncateDiff(files.map(renderNumberedDiff).join("\n\n")),
          graphContext,
        );
        yield* context.client.createIssueComment(
          context.coordinates,
          job.number,
          renderComplianceReport(report),
        );
        yield* clearStatusComment(context.client, context.coordinates, job.number, ownBotLogin);
        return {
          summary: `${report.findings.length} compliance finding(s)`,
          model: llm.model,
        } satisfies RunReport;
      }),
    );

  const FixCi = (job: JobOf<"FixCi">) =>
    Effect.gen(function* () {
      const context = yield* repoContext(job);
      if (!context.enabled) {
        return;
      }
      const pull = yield* context.client.getPull(context.coordinates, job.number);
      const config = yield* context.config(pull.base.ref);
      const isFork = pull.head.repo === null || pull.head.repo.id !== pull.base.repo.id;
      if (
        !config.agents.ciFixer ||
        isFork ||
        pull.state !== "open" ||
        pull.head.sha !== job.headSha
      ) {
        return;
      }
      const attempts = yield* store.countRuns(job.installationId, job.repoId, job.number, "ci_fix");
      if (attempts >= config.agents.maxCiFixAttempts) {
        yield* Effect.logInfo(`CI fixer attempt limit reached for #${job.number}`);
        return;
      }
      yield* recorded(
        "ci_fix",
        job,
        Effect.gen(function* () {
          const gate = yield* checkGate(
            entitlements
              .requireFeature(job.installationId, "ciFixer")
              .pipe(Effect.andThen(entitlements.checkQuota(job.installationId, "agentRuns"))),
          );
          if (Option.isSome(gate)) {
            return planSkipReport(gate.value);
          }
          const llm = yield* llmFor(job.installationId, "review", config, job.repoId);
          const files = yield* reviewer.changedFiles(
            context.client,
            context.coordinates,
            job.number,
          );
          const outcome = yield* fixCi({
            client: context.client,
            coordinates: context.coordinates,
            runId: job.runId,
            prNumber: job.number,
            headBranch: job.headBranch,
            headSha: job.headSha,
            changedPaths: files.map((file) => file.path),
            diff: truncateDiff(files.map(renderNumberedDiff).join("\n\n")),
            checkSyntax: (path, content) =>
              graph.checkSyntax?.(path, content) ?? Effect.succeed(true),
            llm,
          });
          return {
            status: outcome._tag === "Committed" ? "succeeded" : "skipped",
            summary:
              outcome._tag === "Committed"
                ? `pushed ${outcome.sha}: ${outcome.rootCause}`
                : outcome._tag,
            model: llm.model,
            details: {
              headSha: job.headSha,
              runId: job.runId,
              outcome: outcome._tag,
              usage: readLlmUsage(llm),
            },
          } satisfies RunReport;
        }),
      );
    });

  return {
    SummarizePullRequest,
    AnswerQuestion,
    ApplyReviewFix,
    GenerateReleaseNotes,
    RunComplianceScan,
    FixCi,
  };
});
