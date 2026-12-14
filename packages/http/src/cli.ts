import { Auth } from "@cucabot/auth";
import { Entitlements } from "@cucabot/billing";
import { buildReviewContext, CodeGraph, renderContext } from "@cucabot/code-graph";
import { AppConfig, resolveRepoConfig } from "@cucabot/config";
import {
  CliAskInput,
  CliComplianceInput,
  CliGraphImpactInput,
  CliPrActionInput,
  CliPrPromptInput,
  CliResolveRepoInput,
  CliReviewInput,
  CliSummaryInput,
  CreateCliTokenInput,
} from "@cucabot/contract";
import { InvalidInputError, NotFoundError, truncate } from "@cucabot/core";
import { GitHubApp, parseUnifiedDiff, renderNumberedDiff } from "@cucabot/github";
import { JobQueue } from "@cucabot/jobs";
import { readLlmUsage } from "@cucabot/llm";
import { Memories, renderMemories } from "@cucabot/memory";
import {
  buildFixAllPrompt,
  Category,
  Severity,
  storedFindingDetail,
  generateSummary,
  renderSummary,
  Reviewer,
  ReviewStore,
} from "@cucabot/review";
import { renderComplianceReport, runComplianceScan, scanSecrets } from "@cucabot/security";
import { Tenancy } from "@cucabot/tenancy";
import { Clock, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { currentUser } from "./auth.ts";
import { makeRateLimiter, RateLimitedError } from "./rateLimit.ts";
import { respond } from "./respond.ts";
import { makeGatedModels } from "./spend.ts";

const TokenParams = Schema.Struct({ tokenId: Schema.String });
const body = <A>(schema: Schema.Codec<A, unknown>) => HttpServerRequest.schemaBodyJson(schema);

const toFileMap = (
  files: ReadonlyArray<{ readonly path: string; readonly content: string }> | undefined,
): ReadonlyMap<string, string> => new Map((files ?? []).map((file) => [file.path, file.content]));

const ASK_SYSTEM = `You are a senior engineer answering questions about a developer's local code changes and repository.
Use the diff, code graph context, and team memory provided. Be direct, concrete, and cite file paths when relevant.`;

/** CLI-specific routes: token management + thin-client server-side execution. */
export const CliRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const appConfig = yield* AppConfig;
    const tenancy = yield* Tenancy;
    const entitlements = yield* Entitlements;
    const gatedModel = yield* makeGatedModels;
    const reviewer = yield* Reviewer;
    const store = yield* ReviewStore;
    const graph = yield* CodeGraph;
    const github = yield* GitHubApp;
    const memories = yield* Memories;
    const queue = yield* JobQueue;

    const user = currentUser(auth);

    // Local reviews, summaries, scans and Q&A each spend model tokens; cap how fast
    // one user (or a runaway script with their token) can start them.
    const llmCalls = makeRateLimiter({ windowMillis: 10 * 60 * 1000, limit: 60 });
    const limitLlmCalls = (userId: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          llmCalls.hit(userId, now)
            ? Effect.void
            : Effect.fail(
                new RateLimitedError({
                  message:
                    "Too many model requests from this account. Wait a few minutes and retry.",
                }),
              ),
        ),
      );

    const fallbackReaderFor = (installationId: number, repoId: number | undefined) =>
      Effect.gen(function* () {
        if (repoId === undefined) {
          return undefined;
        }
        const repoOption = yield* tenancy.getRepository(repoId);
        if (Option.isNone(repoOption) || repoOption.value.installationId !== installationId) {
          return undefined;
        }
        const repo = repoOption.value;
        const client = github.forInstallation(installationId);
        const coordinates = { owner: repo.owner, repo: repo.name };
        const ref = repo.indexedSha ?? repo.defaultBranch;
        return (path: string) => client.getFileContent(coordinates, path, ref);
      });

    /**
     * Repo settings for a CLI request. Also checks that the repo belongs to the
     * installation, so a member of one installation can't read another's graph
     * context or settings by passing its repoId.
     */
    const resolveConfig = (installationId: number, repoId: number | undefined) =>
      Effect.gen(function* () {
        if (repoId !== undefined) {
          const repository = yield* tenancy.getRepository(repoId);
          if (Option.isNone(repository) || repository.value.installationId !== installationId) {
            return yield* new NotFoundError({ entity: "repository", id: String(repoId) });
          }
        }
        const settings = yield* tenancy.effectiveSettings(installationId, repoId);
        return yield* resolveRepoConfig([settings.defaults ?? {}]);
      });

    // ── Personal CLI / CI Tokens ──────────────────────────────────────────

    yield* router.add(
      "GET",
      "/api/cli/tokens",
      respond(user.pipe(Effect.flatMap((session) => auth.listCliTokens(session.userId)))),
    );

    yield* router.add(
      "POST",
      "/api/cli/tokens",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          const input = yield* body(CreateCliTokenInput);
          const kind = input.kind ?? "personal";
          if (kind === "ci") {
            if (input.installationId === undefined) {
              return yield* new InvalidInputError({
                message: "Headless CI tokens require an installationId",
              });
            }
            yield* tenancy.requireMember(session.userId, input.installationId);
            yield* entitlements.requireFeature(input.installationId, "ciTokens");
          }
          return yield* auth.createCliToken({
            userId: session.userId,
            label: input.label,
            kind,
            installationId: input.installationId ?? null,
            ...(input.ttlDays === undefined ? {} : { ttlDays: input.ttlDays }),
          });
        }),
        201,
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/cli/tokens/:tokenId",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          const params = yield* HttpRouter.schemaPathParams(TokenParams);
          yield* auth.revokeCliToken(session.userId, params.tokenId);
          return { revoked: true };
        }),
      ),
    );

    // ── Repo resolution from local Git remote ─────────────────────────────

    yield* router.add(
      "POST",
      "/api/cli/resolve-repo",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          const input = yield* body(CliResolveRepoInput);
          const memberships = yield* tenancy.memberships(session.userId);
          const ownerLower = input.owner.toLowerCase();
          const repoLower = input.repo.toLowerCase();
          for (const membership of memberships) {
            const [installation, repos] = yield* Effect.all([
              tenancy.getInstallation(membership.installationId),
              tenancy.listRepositories(membership.installationId),
            ]);
            const matched = repos.find(
              (candidate) =>
                candidate.owner.toLowerCase() === ownerLower &&
                candidate.name.toLowerCase() === repoLower,
            );
            if (matched !== undefined && Option.isSome(installation)) {
              return {
                installationId: installation.value.id,
                account: installation.value.accountLogin,
                repoId: matched.id,
                owner: matched.owner,
                name: matched.name,
                defaultBranch: matched.defaultBranch,
                enabled: matched.enabled,
                indexedSha: matched.indexedSha,
              };
            }
          }
          return yield* new NotFoundError({
            entity: "repository",
            id: `${input.owner}/${input.repo}`,
          });
        }),
      ),
    );

    // ── Local Diff Review ─────────────────────────────────────────────────

    yield* router.add(
      "POST",
      "/api/cli/review",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          yield* limitLlmCalls(session.userId);
          const input = yield* body(CliReviewInput);
          yield* tenancy.requireMember(session.userId, input.installationId);
          yield* entitlements.requireWithinRepoLimit(input.installationId);
          yield* entitlements.checkQuota(input.installationId, "reviews");
          const parsedFiles = parseUnifiedDiff(input.diff);
          if (parsedFiles.length === 0) {
            return yield* new InvalidInputError({ message: "No reviewable diff hunks found" });
          }
          const baseConfig = yield* resolveConfig(input.installationId, input.repoId);
          const requestedConfig =
            input.sensitivity === undefined
              ? baseConfig
              : {
                  ...baseConfig,
                  reviews: { ...baseConfig.reviews, sensitivity: input.sensitivity },
                };
          const config = yield* entitlements.clampReviewConfig(
            input.installationId,
            requestedConfig,
          );
          const llm = yield* gatedModel(input.installationId, "review", config, input.repoId);
          const fallbackReadFile = yield* fallbackReaderFor(input.installationId, input.repoId);
          const instructionFiles = (input.instructionFiles ?? []).map((file) => ({
            path: file.path,
            content: file.content,
            source: "auto-detected" as const,
          }));
          const outcome = yield* reviewer.reviewLocalDiff({
            installationId: input.installationId,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            files: parsedFiles,
            fileContents: toFileMap(input.files),
            ...(instructionFiles.length === 0 ? {} : { instructionFiles }),
            ...(fallbackReadFile === undefined ? {} : { fallbackReadFile }),
            title: input.title ?? "Local changes",
            description: input.description ?? "",
            config,
            llm,
          });
          const reviewId = randomUUID();
          const reportUrl = `${appConfig.publicUrl.replace(/\/+$/, "")}/${input.installationId}/reviews/${reviewId}`;
          yield* store.recordRun({
            id: reviewId,
            installationId: input.installationId,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            kind: "review",
            status: "succeeded",
            model: outcome.model,
            summary: `${outcome.verdict}: ${outcome.findings.length} finding(s) (CLI)`,
            details: {
              source: "cli",
              title: input.title ?? "Local changes",
              author: session.name || session.email,
              verdict: outcome.verdict,
              incremental: false,
              sensitivity: config.reviews.sensitivity,
              reviewedFiles: outcome.reviewedFiles,
              filePaths: parsedFiles.map((file) => file.path),
              omittedFiles: outcome.omittedFiles,
              additions: parsedFiles.reduce((sum, file) => sum + file.additions, 0),
              deletions: parsedFiles.reduce((sum, file) => sum + file.deletions, 0),
              fixed: 0,
              resolvedTitles: [],
              guidelinesApplied: outcome.guidelinesApplied,
              memoriesApplied: outcome.memoriesApplied,
              usage: outcome.usage,
              secrets: outcome.secrets,
              findings: outcome.findings.map((finding) => storedFindingDetail(finding)),
            },
            durationMillis: outcome.durationMillis,
          });
          return {
            reviewId,
            reportUrl,
            verdict: outcome.verdict,
            reviewedFiles: outcome.reviewedFiles,
            omittedFiles: outcome.omittedFiles,
            findings: outcome.findings.map((finding) => ({
              path: finding.path,
              line: finding.line,
              endLine: finding.endLine,
              severity: finding.severity,
              category: finding.category,
              blocker: finding.blocker,
              confidence: finding.confidence,
              title: finding.title,
              explanation: finding.explanation,
              ...(finding.impact === "" ? {} : { impact: finding.impact }),
              suggestion: finding.suggestion,
            })),
            secrets: outcome.secrets,
            guidelinesApplied: outcome.guidelinesApplied,
            model: outcome.model,
            durationMillis: outcome.durationMillis,
          };
        }),
      ),
    );

    // ── Local Diff Summary ────────────────────────────────────────────────

    yield* router.add(
      "POST",
      "/api/cli/summary",
      respond(
        Effect.gen(function* () {
          const startedAt = yield* Clock.currentTimeMillis;
          const session = yield* user;
          yield* limitLlmCalls(session.userId);
          const input = yield* body(CliSummaryInput);
          yield* tenancy.requireMember(session.userId, input.installationId);
          yield* entitlements.checkQuota(input.installationId, "agentRuns");
          const files = parseUnifiedDiff(input.diff);
          if (files.length === 0) {
            return yield* new InvalidInputError({ message: "Diff contains no changed files" });
          }
          const config = yield* resolveConfig(input.installationId, input.repoId);
          const llm = yield* gatedModel(input.installationId, "fast", config, input.repoId);
          const fileMap = toFileMap(input.files);
          const graphContext =
            input.repoId === undefined
              ? ""
              : yield* reviewer
                  .contextFor(
                    input.repoId,
                    files,
                    (path) => Effect.succeed(Option.fromNullishOr(fileMap.get(path))),
                    config,
                  )
                  .pipe(Effect.catchTag("GitHubError", () => Effect.succeed("")));
          const summary = yield* generateSummary(llm, {
            title: input.title ?? "Local changes",
            description: input.description ?? "",
            files,
            context: graphContext,
          });
          const durationMillis = (yield* Clock.currentTimeMillis) - startedAt;
          yield* store.recordRun({
            installationId: input.installationId,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            kind: "summary",
            status: "succeeded",
            model: llm.model,
            summary: "CLI local summary",
            details: { source: "cli", usage: readLlmUsage(llm) },
            durationMillis,
          });
          return {
            overview: summary.overview,
            markdown: renderSummary(summary, config.summary.level, files, {
              appSlug: appConfig.github.appSlug,
            }),
            model: llm.model,
          };
        }),
      ),
    );

    // ── Local Security & SOC 2 Compliance Scan ───────────────────────────

    yield* router.add(
      "POST",
      "/api/cli/compliance",
      respond(
        Effect.gen(function* () {
          const startedAt = yield* Clock.currentTimeMillis;
          const session = yield* user;
          yield* limitLlmCalls(session.userId);
          const input = yield* body(CliComplianceInput);
          yield* tenancy.requireMember(session.userId, input.installationId);
          yield* entitlements.requireFeature(input.installationId, "complianceScan");
          yield* entitlements.checkQuota(input.installationId, "agentRuns");
          const files = parseUnifiedDiff(input.diff);
          if (files.length === 0) {
            return yield* new InvalidInputError({ message: "Diff contains no changed files" });
          }
          const config = yield* resolveConfig(input.installationId, input.repoId);
          const llm = yield* gatedModel(input.installationId, "review", config, input.repoId);
          const fileMap = toFileMap(input.files);
          const graphContext =
            input.repoId === undefined
              ? ""
              : yield* reviewer
                  .contextFor(
                    input.repoId,
                    files,
                    (path) => Effect.succeed(Option.fromNullishOr(fileMap.get(path))),
                    config,
                  )
                  .pipe(Effect.catchTag("GitHubError", () => Effect.succeed("")));
          const secrets = scanSecrets(files).map((secret) => ({
            path: secret.path,
            line: secret.line,
            title: secret.title,
            preview: secret.preview,
          }));
          const report = yield* runComplianceScan(
            llm,
            truncate(files.map(renderNumberedDiff).join("\n\n"), 120_000),
            graphContext,
          );
          const durationMillis = (yield* Clock.currentTimeMillis) - startedAt;
          yield* store.recordRun({
            installationId: input.installationId,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            kind: "compliance",
            status: "succeeded",
            model: llm.model,
            summary: `${report.findings.length} compliance finding(s) (CLI)`,
            details: { source: "cli", usage: readLlmUsage(llm) },
            durationMillis,
          });
          return {
            secrets,
            markdown: renderComplianceReport(report),
            findingsCount: report.findings.length,
            model: llm.model,
          };
        }),
      ),
    );

    // ── Local Q&A with Code Graph & Memory ───────────────────────────────

    yield* router.add(
      "POST",
      "/api/cli/ask",
      respond(
        Effect.gen(function* () {
          const startedAt = yield* Clock.currentTimeMillis;
          const session = yield* user;
          yield* limitLlmCalls(session.userId);
          const input = yield* body(CliAskInput);
          yield* tenancy.requireMember(session.userId, input.installationId);
          yield* entitlements.checkQuota(input.installationId, "agentRuns");
          const config = yield* resolveConfig(input.installationId, input.repoId);
          const llm = yield* gatedModel(input.installationId, "review", config, input.repoId);
          const files = input.diff === undefined ? [] : parseUnifiedDiff(input.diff);
          const fileMap = toFileMap(input.files);
          const [graphContext, learned] = yield* Effect.all([
            input.repoId === undefined || files.length === 0
              ? Effect.succeed("")
              : reviewer
                  .contextFor(
                    input.repoId,
                    files,
                    (path) => Effect.succeed(Option.fromNullishOr(fileMap.get(path))),
                    config,
                  )
                  .pipe(Effect.catchTag("GitHubError", () => Effect.succeed(""))),
            input.repoId === undefined
              ? Effect.succeed([])
              : memories.relevant(
                  input.installationId,
                  input.repoId,
                  files.map((file) => file.path),
                  input.question,
                  8,
                ),
          ]);
          const prompt = [
            `Question: ${input.question}`,
            learned.length === 0 ? "" : `## Team memory\n${renderMemories(learned)}`,
            graphContext === "" ? "" : `## Code graph context\n${graphContext}`,
            files.length === 0
              ? ""
              : `## Local diff\n${truncate(files.map(renderNumberedDiff).join("\n\n"), 80_000)}`,
          ]
            .filter((part) => part !== "")
            .join("\n\n");
          const answer = yield* llm.generateText({ system: ASK_SYSTEM, prompt });
          const durationMillis = (yield* Clock.currentTimeMillis) - startedAt;
          yield* store.recordRun({
            installationId: input.installationId,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            kind: "answer",
            status: "succeeded",
            model: llm.model,
            summary: "CLI question answered",
            details: { source: "cli", usage: readLlmUsage(llm) },
            durationMillis,
          });
          return { answer, model: llm.model };
        }),
      ),
    );

    // ── Server Code Graph Impact Query ───────────────────────────────────

    yield* router.add(
      "POST",
      "/api/cli/graph/impact",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          const input = yield* body(CliGraphImpactInput);
          yield* tenancy.requireMember(session.userId, input.installationId);
          const config = yield* resolveConfig(input.installationId, input.repoId);
          const indexed = yield* graph.isIndexed(input.repoId);
          if (!indexed) {
            return { indexed: false, context: "", paths: input.paths };
          }
          const fileMap = toFileMap(input.files);
          const pseudoFiles = input.paths.map((path) => ({
            path,
            previousPath: undefined,
            status: "modified",
            additions: 1,
            deletions: 0,
            patch: undefined,
            hunks: [],
          }));
          const context = yield* buildReviewContext({
            repoId: input.repoId,
            files: pseudoFiles,
            readFile: (path) => Effect.succeed(Option.fromNullishOr(fileMap.get(path))),
            depth: config.codeGraph.depth,
            budgetTokens: config.codeGraph.contextTokens,
          }).pipe(Effect.provideService(CodeGraph, graph));
          return {
            indexed: true,
            context: renderContext(context),
            paths: input.paths,
          };
        }),
      ),
    );

    // ── Fix-all prompt ───────────────────────────────────────────────────

    yield* router.add(
      "POST",
      "/api/cli/pr/prompt",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          const input = yield* body(CliPrPromptInput);
          yield* tenancy.requireMember(session.userId, input.installationId);
          const repository = yield* tenancy.getRepository(input.repoId);
          if (
            Option.isNone(repository) ||
            repository.value.installationId !== input.installationId
          ) {
            return yield* new NotFoundError({ entity: "repository", id: String(input.repoId) });
          }
          const key = { repoId: repository.value.id, number: input.prNumber };
          const [rows, pull] = yield* Effect.all([store.findingsFor(key), store.getPull(key)]);
          const open = rows.filter((row) => row.status === "open");
          const prompt =
            open.length === 0
              ? null
              : buildFixAllPrompt({
                  repo: `${repository.value.owner}/${repository.value.name}`,
                  number: input.prNumber,
                  title: Option.match(pull, {
                    onNone: () => `Pull request #${input.prNumber}`,
                    onSome: (row) => row.title,
                  }),
                  ...Option.match(pull, {
                    onNone: () => ({}),
                    onSome: (row) => ({ branch: row.headRef }),
                  }),
                  findings: open.map((row) => ({
                    path: row.path,
                    line: row.line ?? 1,
                    endLine: null,
                    severity: Schema.is(Severity)(row.severity) ? row.severity : "medium",
                    category: Schema.is(Category)(row.category) ? row.category : "bug",
                    title: row.title,
                    explanation: row.body,
                    blocker: row.blocker,
                  })),
                });
          return { prNumber: input.prNumber, openFindings: open.length, prompt };
        }),
      ),
    );

    // ── Remote PR Trigger ────────────────────────────────────────────────

    yield* router.add(
      "POST",
      "/api/cli/pr",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          const input = yield* body(CliPrActionInput);
          yield* tenancy.requireMember(session.userId, input.installationId);
          const repository = yield* tenancy.getRepository(input.repoId);
          if (
            Option.isNone(repository) ||
            repository.value.installationId !== input.installationId
          ) {
            return yield* new NotFoundError({ entity: "repository", id: String(input.repoId) });
          }
          const scope = {
            installationId: input.installationId,
            repoId: repository.value.id,
            owner: repository.value.owner,
            repo: repository.value.name,
            number: input.prNumber,
          };
          switch (input.action) {
            case "review":
              yield* queue.enqueue({
                _tag: "ReviewPullRequest",
                ...scope,
                mode: input.full === true ? "full" : "incremental",
                trigger: "command",
              });
              break;
            case "summary":
              yield* queue.enqueue({ _tag: "SummarizePullRequest", ...scope, manual: true });
              break;
            case "release-notes":
              yield* queue.enqueue({ _tag: "GenerateReleaseNotes", ...scope });
              break;
            case "compliance":
              yield* queue.enqueue({ _tag: "RunComplianceScan", ...scope });
              break;
          }
          return { queued: true, action: input.action, prNumber: input.prNumber };
        }),
        202,
      ),
    );
  }),
);
