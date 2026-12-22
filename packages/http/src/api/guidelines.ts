import { resolveRepoConfig } from "@cucabot/config";
import {
  CopyBulkInput,
  CopyTargetInput,
  CreateGuidelineInput,
  SharedRuleModeInput,
  TestGuidelineInput,
  UpdateGuidelineInput,
} from "@cucabot/contract";
import { InvalidInputError, NotFoundError } from "@cucabot/core";
import { parseUnifiedDiff } from "@cucabot/github";
import { buildAgentPrompt } from "@cucabot/review";
import { Clock, Effect, Layer, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { respond } from "../respond.ts";
import { makeGatedModels } from "../spend.ts";
import {
  InstallationParams,
  GuidelineParams,
  RepoScopeQuery,
  body,
  REMAP_WINDOW_MILLIS,
  REMAP_LIMIT,
  allowWithinWindow,
  makeApiContext,
} from "./shared.ts";

/** Dashboard guidelines and the shared rules repository. */
export const GuidelineRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const {
      router,
      tenancy,
      entitlements,
      guidelines,
      reviewer,
      store,
      queue,
      remapHistory,
      authorize,
    } = yield* makeApiContext;
    const gatedModel = yield* makeGatedModels;

    yield* router.add(
      "GET",
      "/api/installations/:id/guidelines",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          return yield* guidelines.listRepoGuidelines(params.id, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/guidelines",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(CreateGuidelineInput);
          yield* entitlements.checkGuidelineLimit(params.id);
          const id = yield* guidelines.createRepoGuideline({
            installationId: params.id,
            title: input.title,
            content: input.content,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            ...(input.pathGlob === undefined ? {} : { pathGlob: input.pathGlob }),
            ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          });
          return { id };
        }),
        201,
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/guidelines/:guidelineId",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(GuidelineParams, "admin");
          const patch = yield* body(UpdateGuidelineInput);
          yield* guidelines.updateRepoGuideline(params.id, params.guidelineId, patch);
          return { updated: true };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/guidelines/:guidelineId",
      respond(
        authorize(GuidelineParams, "admin").pipe(
          Effect.flatMap(({ params }) =>
            guidelines.deleteRepoGuideline(params.id, params.guidelineId),
          ),
          Effect.as({ deleted: true }),
        ),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/guidelines/:guidelineId/copy",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(GuidelineParams, "admin");
          const input = yield* body(CopyTargetInput);
          yield* entitlements.checkGuidelineLimit(params.id);
          const id = yield* guidelines.copyRepoGuideline(
            params.id,
            params.guidelineId,
            input.targetRepoId,
          );
          return { id };
        }),
        201,
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/guidelines/copy-all",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(CopyBulkInput);
          yield* entitlements.checkGuidelineLimit(params.id);
          const copied = yield* guidelines.copyAllRepoGuidelines(
            params.id,
            input.sourceRepoId,
            input.targetRepoId,
          );
          return { copied };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/guidelines/test",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(TestGuidelineInput);
          yield* entitlements.checkQuota(params.id, "reviews");
          const parsedFiles = parseUnifiedDiff(input.diff);
          if (parsedFiles.length === 0) {
            return yield* new InvalidInputError({
              message: "Paste a unified git diff (starting with `diff --git ...`) to test.",
            });
          }
          const repoId = input.repoId ?? undefined;
          if (repoId !== undefined) {
            const repo = yield* tenancy.getRepository(repoId);
            if (Option.isNone(repo) || repo.value.installationId !== params.id) {
              return yield* new NotFoundError({ entity: "repository", id: String(repoId) });
            }
          }
          const settings = yield* tenancy.effectiveSettings(params.id, repoId);
          const baseConfig = yield* resolveRepoConfig([settings.defaults ?? {}]);
          const config = yield* entitlements.clampReviewConfig(
            params.id,
            input.sensitivity === undefined
              ? baseConfig
              : {
                  ...baseConfig,
                  reviews: { ...baseConfig.reviews, sensitivity: input.sensitivity },
                },
          );
          const llm = yield* gatedModel(params.id, "review", config, repoId);
          const outcome = yield* reviewer.reviewLocalDiff({
            installationId: params.id,
            ...(repoId === undefined ? {} : { repoId }),
            files: parsedFiles,
            fileContents: new Map(),
            extraGuidelines: [{ title: input.title, content: input.content }],
            title: `Guideline dry-run: ${input.title}`,
            description: "",
            config,
            llm,
          });
          yield* store.recordRun({
            installationId: params.id,
            ...(repoId === undefined ? {} : { repoId }),
            kind: "review",
            status: "succeeded",
            model: outcome.model,
            summary: `guideline dry-run (${outcome.verdict}): ${outcome.findings.length} finding(s)`,
            details: {
              source: "cli",
              title: `Guideline dry-run: ${input.title}`,
              verdict: outcome.verdict,
              reviewedFiles: outcome.reviewedFiles,
              usage: outcome.usage,
            },
            durationMillis: outcome.durationMillis,
          });
          return {
            verdict: outcome.verdict,
            reviewedFiles: outcome.reviewedFiles,
            unreviewedFiles: outcome.omittedFiles.length,
            model: outcome.model,
            durationMillis: outcome.durationMillis,
            findings: outcome.findings.map((finding) => ({
              fingerprint: finding.fingerprint,
              path: finding.path,
              line: finding.line,
              endLine: finding.endLine,
              severity: finding.severity,
              category: finding.category,
              blocker: finding.blocker,
              confidence: finding.confidence,
              title: finding.title,
              explanation: finding.explanation,
              impact: finding.impact,
              suggestion: finding.suggestion,
              diffSnippet: finding.diffSnippet ?? null,
              agentPrompt: buildAgentPrompt(finding),
              placement: finding.placement,
              status: "open" as const,
              commentId: null,
            })),
          };
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/shared-rules",
      respond(
        authorize(InstallationParams).pipe(
          Effect.flatMap(({ params }) => guidelines.listSharedRules(params.id)),
        ),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/shared-rules/remap",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          yield* entitlements.requireFeature(params.id, "sharedRules");
          const now = yield* Clock.currentTimeMillis;
          const decision = allowWithinWindow(
            remapHistory.get(params.id) ?? [],
            now,
            REMAP_WINDOW_MILLIS,
            REMAP_LIMIT,
          );
          remapHistory.set(params.id, decision.history);
          if (!decision.allowed) {
            return yield* new InvalidInputError({
              message: "Re-map is limited to 3 runs per 10 minutes",
            });
          }
          yield* queue.enqueue({ _tag: "SyncSharedRules", installationId: params.id });
          return { queued: true };
        }),
        202,
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/shared-rules",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          yield* entitlements.requireFeature(params.id, "sharedRules");
          const input = yield* body(SharedRuleModeInput);
          yield* guidelines.setSharedRuleMode(params.id, input.path, input.mode);
          return input;
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/shared-rules",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const { sharedRules: _removed, ...rest } = yield* tenancy.settings(params.id);
          yield* tenancy.updateSettings(params.id, rest);
          yield* guidelines.disableSharedRules(params.id);
          return { disabled: true };
        }),
      ),
    );
  }),
);
