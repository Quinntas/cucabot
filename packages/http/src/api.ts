import { Auth } from "@cucabot/auth";
import { Entitlements } from "@cucabot/billing";
import { CodeGraph } from "@cucabot/code-graph";
import { AppConfig, isSuperAdmin, resolveRepoConfig } from "@cucabot/config";
import {
  AccountCredentialInput,
  AddMemberInput,
  AgentRunKind,
  ApiKeyCredentialInput,
  ConnectCompleteInput,
  ConnectDisconnectInput,
  ConnectProviderId,
  ConnectStartInput,
  CopyBulkInput,
  CopyTargetInput,
  CreateGuidelineInput,
  CreateMemoryInput,
  CredentialPatch,
  LlmUsageView,
  MemoryPatch,
  type PlanFeatureKey,
  ProviderId,
  RerunReviewInput,
  ReviewOmittedFile,
  SecretInput,
  SetRepositoryEnabledInput,
  SharedRuleModeInput,
  TestGuidelineInput,
  UpdateFindingStatusInput,
  UpdateGuidelineInput,
  UpdateMemberRoleInput,
} from "@cucabot/contract";
import { InvalidInputError, NotFoundError } from "@cucabot/core";
import { connectCookieName, Credentials } from "@cucabot/credentials";
import { GitHubApp, parseUnifiedDiff } from "@cucabot/github";
import { Guidelines } from "@cucabot/guidelines";
import { Insights } from "@cucabot/insights";
import { JobQueue } from "@cucabot/jobs";
import { Models } from "@cucabot/llm";
import { Memories } from "@cucabot/memory";
import { buildAgentPrompt, Reviewer, ReviewStore } from "@cucabot/review";
import { InstallationSettings, SecretName, Tenancy } from "@cucabot/tenancy";
import { Clock, Duration, Effect, Layer, Option, Predicate, Redacted, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { currentUser } from "./auth.ts";
import { publicMessage, respond, respondWith } from "./respond.ts";
import { runningJobsToActivity } from "./runningJobs.ts";

const InstallationParams = Schema.Struct({ id: Schema.NumberFromString });
const CredentialParams = Schema.Struct({
  id: Schema.NumberFromString,
  credentialId: Schema.String,
});
const ConnectCallbackParams = Schema.Struct({ provider: ConnectProviderId });
const LinkedAccountParams = Schema.Struct({ provider: Schema.Literals(["github", "google"]) });

/** Connect-flow cookies are only ever read by the callback routes below `/api/connect`. */
const CONNECT_COOKIE_PATH = "/api/connect";

const clearConnectCookie = (provider: ConnectProviderId) =>
  HttpServerResponse.expireCookieUnsafe(connectCookieName(provider), {
    path: CONNECT_COOKIE_PATH,
  });

const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

/** Pure: a minimal page for connect callbacks that can't be tied to an installation. */
export const connectErrorPage = (message: string, homeUrl: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connection failed</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5;color:#111;background:#fff}@media (prefers-color-scheme:dark){body{color:#eee;background:#111}a{color:#8ab4ff}}</style></head><body><h1>Connection failed</h1><p>${escapeHtml(message)}</p><p><a href="${escapeHtml(homeUrl)}">Back to the dashboard</a></p></body></html>`;

const htmlPage = (body: string, status: number) =>
  HttpServerResponse.text(body, { status, contentType: "text/html; charset=utf-8" });

/** Pure: the Models page URL a connect callback returns to, with its outcome. */
export const modelsReturnUrl = (
  publicUrl: string,
  installationId: number,
  repoId: number | null,
  outcome: { readonly connected: string } | { readonly connect_error: string },
): string => {
  const params = new URLSearchParams();
  if (repoId !== null) {
    params.set("repo", String(repoId));
  }
  for (const [key, value] of Object.entries(outcome)) {
    params.set(key, value);
  }
  return `${publicUrl}/${installationId}/models?${params.toString()}`;
};

const MemoryParams = Schema.Struct({ id: Schema.NumberFromString, memoryId: Schema.String });
const GuidelineParams = Schema.Struct({ id: Schema.NumberFromString, guidelineId: Schema.String });
const MemberParams = Schema.Struct({ id: Schema.NumberFromString, userId: Schema.String });
const InviteParams = Schema.Struct({ id: Schema.NumberFromString, inviteId: Schema.String });
const SecretParams = Schema.Struct({ id: Schema.NumberFromString, name: SecretName });
const RepositoryParams = Schema.Struct({
  id: Schema.NumberFromString,
  repoId: Schema.NumberFromString,
});
const ReviewParams = Schema.Struct({
  id: Schema.NumberFromString,
  reviewId: Schema.String,
});
const ReviewFindingParams = Schema.Struct({
  id: Schema.NumberFromString,
  reviewId: Schema.String,
  fingerprint: Schema.String,
});

const StoredFindingDetail = Schema.Struct({
  fingerprint: Schema.optionalKey(Schema.String),
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  endLine: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  severity: Schema.String,
  category: Schema.String,
  blocker: Schema.Boolean,
  confidence: Schema.Number,
  title: Schema.String,
  explanation: Schema.String,
  impact: Schema.optionalKey(Schema.String),
  suggestion: Schema.optionalKey(Schema.NullOr(Schema.String)),
  diffSnippet: Schema.optionalKey(Schema.NullOr(Schema.String)),
  agentPrompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  placement: Schema.optionalKey(
    Schema.Literals(["inline", "outside-diff", "suppressed", "overflow"]),
  ),
  commentId: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});

const StoredSecretDetail = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  title: Schema.String,
  preview: Schema.String,
});

const StoredReviewDetails = Schema.Struct({
  source: Schema.optionalKey(Schema.Literals(["pr", "cli"])),
  title: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(Schema.String),
  headSha: Schema.optionalKey(Schema.String),
  headRef: Schema.optionalKey(Schema.String),
  baseRef: Schema.optionalKey(Schema.String),
  verdict: Schema.optionalKey(Schema.Literals(["ready_to_merge", "needs_changes"])),
  incremental: Schema.optionalKey(Schema.Boolean),
  sensitivity: Schema.optionalKey(Schema.String),
  reviewedFiles: Schema.optionalKey(Schema.Number),
  filePaths: Schema.optionalKey(Schema.Array(Schema.String)),
  omittedFiles: Schema.optionalKey(Schema.Array(ReviewOmittedFile)),
  additions: Schema.optionalKey(Schema.Number),
  deletions: Schema.optionalKey(Schema.Number),
  fixed: Schema.optionalKey(Schema.Number),
  resolvedTitles: Schema.optionalKey(Schema.Array(Schema.String)),
  guidelinesApplied: Schema.optionalKey(Schema.Array(Schema.String)),
  memoriesApplied: Schema.optionalKey(Schema.Array(Schema.String)),
  contextSummary: Schema.optionalKey(
    Schema.Struct({
      changedSymbols: Schema.Number,
      relatedItems: Schema.Number,
      dependents: Schema.Number,
      tests: Schema.Number,
    }),
  ),
  usage: Schema.optionalKey(LlmUsageView),
  secrets: Schema.optionalKey(Schema.Array(StoredSecretDetail)),
  findings: Schema.optionalKey(Schema.Array(StoredFindingDetail)),
});
const decodeStoredReviewDetails = Schema.decodeUnknownOption(StoredReviewDetails);

const RepoScopeQuery = Schema.Struct({ repoId: Schema.optionalKey(Schema.NumberFromString) });
const InsightsQuery = Schema.Struct({
  days: Schema.optionalKey(Schema.NumberFromString),
  repoId: Schema.optionalKey(Schema.NumberFromString),
});
const RunsQuery = Schema.Struct({
  kind: Schema.optionalKey(AgentRunKind),
  limit: Schema.optionalKey(Schema.NumberFromString),
  repoId: Schema.optionalKey(Schema.NumberFromString),
});
const GraphQuery = Schema.Struct({
  q: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.NumberFromString),
});

const body = <A>(schema: Schema.Codec<A, unknown>) => HttpServerRequest.schemaBodyJson(schema);

const REMAP_WINDOW_MILLIS = 10 * 60 * 1000;
const REMAP_LIMIT = 3;

/** Pure: sliding-window limiter state update; returns whether the call is allowed. */
export const allowWithinWindow = (
  history: ReadonlyArray<number>,
  now: number,
  windowMillis: number,
  limit: number,
): { readonly allowed: boolean; readonly history: ReadonlyArray<number> } => {
  const recent = history.filter((timestamp) => now - timestamp < windowMillis);
  return recent.length >= limit
    ? { allowed: false, history: recent }
    : { allowed: true, history: [...recent, now] };
};

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};

const enabledGatedFeatures = (
  settings: InstallationSettings,
  includeDefaults: boolean,
): ReadonlySet<PlanFeatureKey> => {
  const needed = new Set<PlanFeatureKey>();
  if (settings.sharedRules !== undefined) {
    needed.add("sharedRules");
  }
  if (settings.jira !== undefined) {
    needed.add("jiraIntegration");
  }
  if (settings.clickup !== undefined) {
    needed.add("clickupIntegration");
  }
  if (settings.notion !== undefined) {
    needed.add("notionIntegration");
  }
  if (settings.digestChannel !== undefined) {
    needed.add("slackDigest");
  }
  const defaults = asRecord(settings.defaults);
  const reviews = asRecord(defaults["reviews"]);
  const agents = asRecord(defaults["agents"]);
  const integrations = asRecord(defaults["integrations"]);
  if (reviews["replyToThreads"] === true) {
    needed.add("threadAutoReply");
  }
  if (agents["reviewFixer"] === true || (includeDefaults && agents["reviewFixer"] === undefined)) {
    needed.add("reviewFixer");
  }
  if (agents["ciFixer"] === true) {
    needed.add("ciFixer");
  }
  if (agents["dependencyBundler"] === true) {
    needed.add("dependencyBundler");
  }
  if (integrations["jiraValidation"] === true) {
    needed.add("jiraIntegration");
  }
  if (integrations["clickupValidation"] === true) {
    needed.add("clickupIntegration");
  }
  if (integrations["notionSync"] === true) {
    needed.add("notionIntegration");
  }
  if (integrations["slackDigest"] === true) {
    needed.add("slackDigest");
  }
  return needed;
};

/** Pure: returns plan-gated features newly enabled by a settings update. */
export const newlyEnabledGatedFeatures = (
  previous: InstallationSettings,
  next: InstallationSettings,
): ReadonlyArray<PlanFeatureKey> => {
  const prevFeatures = enabledGatedFeatures(previous, true);
  const nextFeatures = enabledGatedFeatures(next, false);
  return [...nextFeatures].filter((feature) => !prevFeatures.has(feature));
};

const secretFeatureFor = (name: SecretName): PlanFeatureKey => {
  switch (name) {
    case "jira_token":
      return "jiraIntegration";
    case "clickup_token":
      return "clickupIntegration";
    case "notion_token":
      return "notionIntegration";
    case "slack_webhook_url":
      return "slackDigest";
  }
};

/** REST API for the dashboard: installations, repositories, credentials, settings, guidelines, memory, members, insights. */
export const ApiRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const appConfig = yield* AppConfig;
    const auth = yield* Auth;
    const tenancy = yield* Tenancy;
    const entitlements = yield* Entitlements;
    const credentials = yield* Credentials;
    const memories = yield* Memories;
    const guidelines = yield* Guidelines;
    const insights = yield* Insights;
    const models = yield* Models;
    const reviewer = yield* Reviewer;
    const store = yield* ReviewStore;
    const graph = yield* CodeGraph;
    const github = yield* GitHubApp;
    const queue = yield* JobQueue;
    const remapHistory = new Map<number, ReadonlyArray<number>>();

    const user = currentUser(auth);

    /** Resolves the installation from the path and checks the caller's role. */
    const authorize = <A extends { readonly id: number }>(
      schema: Schema.Codec<A, Readonly<Record<string, string | undefined>>>,
      role?: "admin",
    ) =>
      Effect.gen(function* () {
        const session = yield* user;
        const params = yield* HttpRouter.schemaPathParams(schema);
        yield* tenancy.requireMember(session.userId, params.id, role);
        return { session, params };
      });

    const scopedSettingsView = (installationId: number, repoId: number | undefined) =>
      Effect.gen(function* () {
        const [settings, effective, secrets] = yield* Effect.all([
          repoId === undefined ? tenancy.settings(installationId) : tenancy.repoSettings(repoId),
          tenancy.effectiveSettings(installationId, repoId),
          tenancy.secretStatus(installationId, repoId),
        ]);
        return {
          settings,
          effective,
          configuredSecrets: secrets.configured,
          inheritedSecrets: secrets.inherited,
        };
      });

    yield* router.add("GET", "/healthz", respond(Effect.succeed({ status: "ok" })));

    yield* router.add(
      "GET",
      "/api/me",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          yield* tenancy.acceptPendingInvites(session.userId, session.email);
          const accounts = yield* auth.listAccounts(session.userId);
          const memberships = yield* tenancy.memberships(session.userId);
          return {
            ...session,
            isSuperAdmin: isSuperAdmin(appConfig, session.email),
            githubAppSlug: appConfig.github.appSlug,
            linkedAccounts: accounts.map((account) => ({
              provider: account.providerId,
              scope: account.scope,
            })),
            memberships,
          };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/sync",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          yield* tenancy.acceptPendingInvites(session.userId, session.email);
          const account = yield* auth.findAccount(session.userId, "github");
          if (Option.isNone(account)) {
            return yield* new InvalidInputError({ message: "Sign in with GitHub first" });
          }
          const token = yield* auth.accessToken({
            userId: session.userId,
            accountId: account.value.id,
          });
          const client = github.forUser(token);
          const me = yield* client.getAuthenticatedUser();
          const installations = yield* client.listUserInstallations();
          const memberships = yield* Effect.forEach(
            installations,
            (installation) =>
              Effect.gen(function* () {
                yield* tenancy.upsertInstallation({
                  id: installation.id,
                  accountId: installation.account.id,
                  accountLogin: installation.account.login,
                  accountType:
                    installation.account.type === "Organization" ? "Organization" : "User",
                });
                yield* tenancy.setSuspended(installation.id, installation.suspended_at !== null);
                if (installation.suspended_at === null) {
                  const repos = yield* github
                    .forInstallation(installation.id)
                    .listInstallationRepositories()
                    .pipe(
                      Effect.tapError((error) =>
                        Effect.logWarning("Failed to list installation repositories during sync", {
                          installationId: installation.id,
                          account: installation.account.login,
                          error: String(error),
                        }),
                      ),
                      Effect.option,
                    );
                  if (Option.isSome(repos)) {
                    yield* tenancy.syncRepositories(
                      installation.id,
                      repos.value.map((repo) => ({
                        id: repo.id,
                        owner: repo.owner.login,
                        name: repo.name,
                        defaultBranch: repo.default_branch,
                        private: repo.private,
                      })),
                    );
                  }
                }
                const role =
                  installation.account.type === "Organization"
                    ? yield* client
                        .getOrgMembershipRole(installation.account.login)
                        .pipe(Effect.orElseSucceed(() => "member" as const))
                    : installation.account.login === me.login
                      ? ("admin" as const)
                      : ("member" as const);
                return { installationId: installation.id, role };
              }),
            { concurrency: 4 },
          );
          yield* tenancy.replaceMemberships(session.userId, memberships);
          return { memberships };
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          yield* tenancy.acceptPendingInvites(session.userId, session.email);
          const memberships = yield* tenancy.memberships(session.userId);
          const rows = yield* Effect.forEach(memberships, (membership) =>
            tenancy.getInstallation(membership.installationId).pipe(
              Effect.map((installation) =>
                Option.match(installation, {
                  onNone: () => [],
                  onSome: (value) => [
                    {
                      id: value.id,
                      account: value.accountLogin,
                      type: value.accountType,
                      suspended: value.suspended,
                      role: membership.role,
                    },
                  ],
                }),
              ),
            ),
          );
          return rows.flat();
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/repositories",
      respond(
        authorize(InstallationParams).pipe(
          Effect.flatMap(({ params }) => tenancy.listRepositories(params.id)),
        ),
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/repositories/:repoId",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(RepositoryParams, "admin");
          const input = yield* body(SetRepositoryEnabledInput);
          const existing = yield* tenancy.getRepository(params.repoId);
          if (Option.isNone(existing) || existing.value.installationId !== params.id) {
            return yield* new NotFoundError({ entity: "repository", id: String(params.repoId) });
          }
          if (input.enabled && !existing.value.enabled) {
            yield* entitlements.checkRepoLimit(params.id);
          }
          yield* tenancy.setRepositoryEnabled(params.id, params.repoId, input.enabled);
          if (input.enabled && existing.value.indexedSha === null) {
            const client = github.forInstallation(params.id);
            const sha = yield* client
              .getBranchSha(
                { owner: existing.value.owner, repo: existing.value.name },
                existing.value.defaultBranch,
              )
              .pipe(Effect.orElseSucceed(() => undefined));
            if (sha !== undefined) {
              yield* queue.enqueue(
                {
                  _tag: "IndexRepository",
                  installationId: params.id,
                  repoId: params.repoId,
                  owner: existing.value.owner,
                  repo: existing.value.name,
                  sha,
                },
                { dedupeKey: `index:${params.repoId}:${sha}` },
              );
            }
          }
          return { id: params.repoId, enabled: input.enabled };
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/repositories/:repoId/graph",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(RepositoryParams);
          const query = yield* HttpServerRequest.schemaSearchParams(GraphQuery);
          const existing = yield* tenancy.getRepository(params.repoId);
          if (Option.isNone(existing) || existing.value.installationId !== params.id) {
            return yield* new NotFoundError({ entity: "repository", id: String(params.repoId) });
          }
          const snapshot = yield* graph.inspect(params.repoId, {
            ...(query.q === undefined ? {} : { query: query.q }),
            ...(query.limit === undefined ? {} : { limit: query.limit }),
          });
          return {
            repoId: existing.value.id,
            owner: existing.value.owner,
            name: existing.value.name,
            indexedSha: existing.value.indexedSha,
            indexedAt: existing.value.indexedAt?.toISOString() ?? null,
            ...snapshot,
          };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/repositories/:repoId/reindex",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(RepositoryParams, "admin");
          const repository = yield* tenancy.getRepository(params.repoId);
          if (Option.isNone(repository) || repository.value.installationId !== params.id) {
            return yield* new NotFoundError({ entity: "repository", id: String(params.repoId) });
          }
          const client = github.forInstallation(params.id);
          const sha = yield* client.getBranchSha(
            { owner: repository.value.owner, repo: repository.value.name },
            repository.value.defaultBranch,
          );
          yield* queue.enqueue({
            _tag: "IndexRepository",
            installationId: params.id,
            repoId: params.repoId,
            owner: repository.value.owner,
            repo: repository.value.name,
            sha,
          });
          return { queued: true, sha };
        }),
        202,
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/settings",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          return yield* scopedSettingsView(params.id, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "PUT",
      "/api/installations/:id/settings",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          const settings = yield* body(InstallationSettings);
          const previous =
            query.repoId === undefined
              ? yield* tenancy.settings(params.id)
              : yield* tenancy.repoSettings(query.repoId);
          for (const feature of newlyEnabledGatedFeatures(previous, settings)) {
            yield* entitlements.requireFeature(params.id, feature);
          }
          if (query.repoId === undefined) {
            yield* tenancy.updateSettings(params.id, settings);
            if (settings.sharedRules !== undefined) {
              yield* queue.enqueue({ _tag: "SyncSharedRules", installationId: params.id });
            }
          } else {
            yield* tenancy.updateRepoSettings(params.id, query.repoId, settings);
          }
          return yield* scopedSettingsView(params.id, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "PUT",
      "/api/installations/:id/secrets/:name",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(SecretParams, "admin");
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          const { value } = yield* body(SecretInput);
          yield* entitlements.requireFeature(params.id, secretFeatureFor(params.name));
          yield* tenancy.putSecret(params.id, params.name, Redacted.make(value), query.repoId);
          return { saved: params.name };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/secrets/:name",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(SecretParams, "admin");
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          yield* tenancy.deleteSecret(params.id, params.name, query.repoId);
          return { deleted: true };
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/credentials",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          return yield* credentials.list(params.id, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/api-key",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(ApiKeyCredentialInput);
          const id = yield* credentials.addApiKey({
            installationId: params.id,
            provider: input.provider,
            label: input.label,
            reviewModel: input.reviewModel,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            ...(input.apiKey === undefined ? {} : { apiKey: Redacted.make(input.apiKey) }),
            ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }),
            ...(input.fastModel === undefined ? {} : { fastModel: input.fastModel }),
            ...(input.makeDefault === undefined ? {} : { makeDefault: input.makeDefault }),
          });
          return { id };
        }),
        201,
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/account",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(AccountCredentialInput);
          const id = yield* credentials.addAccount({
            installationId: params.id,
            provider: input.provider,
            userId: session.userId,
            label: input.label,
            reviewModel: input.reviewModel,
            ...(input.repoId === undefined ? {} : { repoId: input.repoId }),
            ...(input.options === undefined ? {} : { options: input.options }),
            ...(input.fastModel === undefined ? {} : { fastModel: input.fastModel }),
            ...(input.makeDefault === undefined ? {} : { makeDefault: input.makeDefault }),
          });
          return { id };
        }),
        201,
      ),
    );

    const connectCookie = (provider: ConnectProviderId, value: string, maxAgeSeconds: number) =>
      HttpServerResponse.setCookieUnsafe(connectCookieName(provider), value, {
        httpOnly: true,
        secure: appConfig.publicUrl.startsWith("https://"),
        sameSite: "lax",
        path: CONNECT_COOKIE_PATH,
        maxAge: Duration.seconds(maxAgeSeconds),
      });

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/connect/start",
      respondWith(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(ConnectStartInput);
          const started = yield* credentials.beginConnect({
            provider: input.provider,
            installationId: params.id,
            userId: session.userId,
            target: {
              label: input.label,
              reviewModel: input.reviewModel,
              ...(input.repoId === undefined || input.repoId === null
                ? {}
                : { repoId: input.repoId }),
              ...(input.fastModel === undefined || input.fastModel === ""
                ? {}
                : { fastModel: input.fastModel }),
              ...(input.makeDefault === undefined ? {} : { makeDefault: input.makeDefault }),
            },
          });
          return HttpServerResponse.jsonUnsafe({
            authorizeUrl: started.authorizeUrl,
            session: started.session,
            returnsToApp: started.returnsToApp,
          }).pipe(connectCookie(input.provider, started.session, started.maxAgeSeconds));
        }),
      ),
    );

    /** Paste fallback: ChatGPT without the loopback relay. */
    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/connect/complete",
      respondWith(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(ConnectCompleteInput);
          const pending = yield* credentials.openConnect(input.provider, input.session);
          if (pending.installationId !== params.id) {
            return yield* new InvalidInputError({
              message: "Invalid connect session. Start again.",
            });
          }
          const id = yield* credentials.connect({
            provider: input.provider,
            userId: session.userId,
            session: input.session,
            redirectUrl: input.redirectUrl,
          });
          return HttpServerResponse.jsonUnsafe({ id }, { status: 201 }).pipe(
            clearConnectCookie(input.provider),
          );
        }),
      ),
    );

    /**
     * Where OpenRouter (and the ChatGPT loopback relay) send the browser back.
     * Stores the credential and redirects to the Models page with the outcome.
     */
    yield* router.add(
      "GET",
      "/api/connect/callback/:provider",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const homeUrl = `${appConfig.publicUrl}/app`;
        const errorPage = (message: string) => htmlPage(connectErrorPage(message, homeUrl), 400);
        const params = yield* HttpRouter.schemaPathParams(ConnectCallbackParams).pipe(
          Effect.option,
        );
        if (Option.isNone(params)) {
          return errorPage("Unknown provider.");
        }
        const provider = params.value.provider;
        const sealed = request.cookies[connectCookieName(provider)];
        if (sealed === undefined || sealed === "") {
          return errorPage(
            "This sign-in can't be matched to one you started in this browser. It may have expired. Start again from the Models page.",
          ).pipe(clearConnectCookie(provider));
        }
        const pending = yield* credentials.openConnect(provider, sealed).pipe(Effect.option);
        if (Option.isNone(pending)) {
          return errorPage("This sign-in expired. Start again from the Models page.").pipe(
            clearConnectCookie(provider),
          );
        }
        const { installationId } = pending.value;
        const repoId = pending.value.target.repoId ?? null;
        const outcome = yield* Effect.gen(function* () {
          const session = yield* user;
          yield* tenancy.requireMember(session.userId, installationId, "admin");
          yield* credentials.connect({
            provider,
            userId: session.userId,
            session: sealed,
            redirectUrl: request.url,
          });
          return { connected: provider } as const;
        }).pipe(
          Effect.catch((error) => {
            const message = publicMessage(error);
            return message === undefined
              ? Effect.logError("Connect callback failed", error).pipe(
                  Effect.as({ connect_error: "Could not finish connecting. Try again." }),
                )
              : Effect.succeed({ connect_error: message });
          }),
        );
        return HttpServerResponse.redirect(
          modelsReturnUrl(appConfig.publicUrl, installationId, repoId, outcome),
          { status: 302 },
        ).pipe(clearConnectCookie(provider));
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Connect callback defect", cause).pipe(
            Effect.as(
              htmlPage(
                connectErrorPage(
                  "Something went wrong. Start again from the Models page.",
                  `${appConfig.publicUrl}/app`,
                ),
                500,
              ),
            ),
          ),
        ),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/disconnect",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(ConnectDisconnectInput);
          const removed = yield* credentials.disconnect(
            params.id,
            input.provider,
            input.repoId ?? null,
          );
          return { removed };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/me/accounts/:provider",
      respond(
        Effect.gen(function* () {
          const session = yield* user;
          const { provider } = yield* HttpRouter.schemaPathParams(LinkedAccountParams);
          const result = yield* auth.unlinkAccount(session.userId, provider);
          if (result === "not_linked") {
            return yield* new InvalidInputError({ message: "That account isn't connected" });
          }
          if (result === "last_account") {
            return yield* new InvalidInputError({
              message:
                "This is your only sign-in account. Connect another one before disconnecting it.",
            });
          }
          return { disconnected: true };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/credentials/:credentialId/default",
      respond(
        authorize(CredentialParams, "admin").pipe(
          Effect.flatMap(({ params }) => credentials.setDefault(params.id, params.credentialId)),
          Effect.as({ default: true }),
        ),
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/credentials/:credentialId",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(CredentialParams, "admin");
          const patch = yield* body(CredentialPatch);
          yield* credentials.update(params.id, params.credentialId, patch);
          return { updated: true };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/credentials/:credentialId",
      respond(
        authorize(CredentialParams, "admin").pipe(
          Effect.flatMap(({ params }) => credentials.remove(params.id, params.credentialId)),
          Effect.as({ deleted: true }),
        ),
      ),
    );

    yield* router.add(
      "GET",
      "/api/providers",
      respond(Effect.succeed({ providers: ProviderId.literals })),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/memories",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          return yield* memories.list(params.id, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/memories",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(CreateMemoryInput);
          if (input.repoId === null) {
            yield* entitlements.requireFeature(params.id, "orgMemoryNorms");
          } else {
            const repo = yield* tenancy.getRepository(input.repoId);
            if (Option.isNone(repo) || repo.value.installationId !== params.id) {
              return yield* new NotFoundError({ entity: "repository", id: String(input.repoId) });
            }
          }
          if (memories.create === undefined) {
            return yield* new InvalidInputError({ message: "Creating memories is unavailable" });
          }
          const id = yield* memories.create({
            installationId: params.id,
            repoId: input.repoId,
            category: input.category,
            pattern: input.pattern,
            rationale: input.rationale,
            ...(input.pathGlob === undefined ? {} : { pathGlob: input.pathGlob }),
            ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
            ...(input.source === undefined ? {} : { source: input.source }),
          });
          return { id };
        }),
        201,
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/memories/:memoryId",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(MemoryParams, "admin");
          const patch = yield* body(MemoryPatch);
          yield* memories.update(params.id, params.memoryId, patch);
          return { updated: true };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/memories/:memoryId/copy",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(MemoryParams, "admin");
          const input = yield* body(CopyTargetInput);
          if (input.targetRepoId === null) {
            yield* entitlements.requireFeature(params.id, "orgMemoryNorms");
          }
          const id = yield* memories.copy(params.id, params.memoryId, input.targetRepoId);
          return { id };
        }),
        201,
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/memories/copy-all",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(CopyBulkInput);
          if (input.targetRepoId === null) {
            yield* entitlements.requireFeature(params.id, "orgMemoryNorms");
          }
          const copied = yield* memories.copyAll(params.id, input.sourceRepoId, input.targetRepoId);
          return { copied };
        }),
      ),
    );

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
          const llm = yield* models.forInstallation(
            params.id,
            "review",
            config.models.review,
            repoId,
          );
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

    yield* router.add(
      "GET",
      "/api/installations/:id/members",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const [members, invites] = yield* Effect.all([
            tenancy.listMembers(params.id),
            tenancy.listInvites(params.id),
          ]);
          return { members, invites };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/members",
      respond(
        Effect.gen(function* () {
          const { params, session } = yield* authorize(InstallationParams, "admin");
          const input = yield* body(AddMemberInput);
          const normalizedEmail = input.email.trim().toLowerCase();
          const [members, invites] = yield* Effect.all([
            tenancy.listMembers(params.id),
            tenancy.listInvites(params.id),
          ]);
          const alreadyExists =
            members.some((member) => member.email.toLowerCase() === normalizedEmail) ||
            invites.some((invite) => invite.email.toLowerCase() === normalizedEmail);
          if (!alreadyExists) {
            yield* entitlements.checkMemberLimit(params.id);
          }
          return yield* tenancy.addOrInviteMember(
            params.id,
            input.email,
            input.role,
            session.userId,
          );
        }),
        201,
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/members/:userId",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(MemberParams, "admin");
          const input = yield* body(UpdateMemberRoleInput);
          yield* tenancy.updateMemberRole(params.id, params.userId, input.role);
          return { updated: true };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/members/:userId",
      respond(
        authorize(MemberParams, "admin").pipe(
          Effect.flatMap(({ params }) => tenancy.removeMember(params.id, params.userId)),
          Effect.as({ deleted: true }),
        ),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/invites/:inviteId",
      respond(
        authorize(InviteParams, "admin").pipe(
          Effect.flatMap(({ params }) => tenancy.deleteInvite(params.id, params.inviteId)),
          Effect.as({ deleted: true }),
        ),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/insights",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(InsightsQuery);
          const requested = Math.min(365, Math.max(1, query.days ?? 30));
          const { days } = yield* entitlements.clampInsightsDays(params.id, requested);
          return yield* insights.overview(params.id, days, query.repoId);
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/runs",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(InstallationParams);
          const query = yield* HttpServerRequest.schemaSearchParams(RunsQuery);
          const limit = Math.min(200, query.limit ?? 50);
          const [now, runningJobs, completedRuns] = yield* Effect.all([
            Clock.currentTimeMillis,
            queue.listRunning(params.id),
            insights.recentRuns(params.id, query.kind, limit, query.repoId),
          ]);
          const runningRuns = runningJobsToActivity(runningJobs, now, {
            ...(query.kind === undefined ? {} : { kind: query.kind }),
            ...(query.repoId === undefined ? {} : { repoId: query.repoId }),
          });
          return [...runningRuns, ...completedRuns].slice(0, limit);
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/installations/:id/reviews/:reviewId",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(ReviewParams);
          const runOption = yield* store.getRun(params.id, params.reviewId);
          if (Option.isNone(runOption) || runOption.value.kind !== "review") {
            return yield* new NotFoundError({ entity: "review", id: params.reviewId });
          }
          const run = runOption.value;
          const details: typeof StoredReviewDetails.Type = Option.getOrElse(
            decodeStoredReviewDetails(run.details),
            (): typeof StoredReviewDetails.Type => ({}),
          );
          const repoOption =
            run.repoId === null ? Option.none() : yield* tenancy.getRepository(run.repoId);
          const repoFullName = Option.isSome(repoOption)
            ? `${repoOption.value.owner}/${repoOption.value.name}`
            : null;
          const pullOption =
            run.repoId !== null && run.prNumber !== null
              ? yield* store.getPull({ repoId: run.repoId, number: run.prNumber })
              : Option.none();
          const prFindings =
            run.repoId !== null && run.prNumber !== null
              ? yield* store.findingsFor({ repoId: run.repoId, number: run.prNumber })
              : [];

          const headSha =
            details.headSha ?? Option.map(pullOption, (p) => p.headSha).pipe(Option.getOrNull);
          const statusByFingerprint = new Map(
            prFindings.map((row) => [row.fingerprint, row.status] as const),
          );
          const commentByFingerprint = new Map(
            prFindings
              .filter((row) => row.commentId !== null)
              .map((row) => [row.fingerprint, row.commentId] as const),
          );

          const normalizedFindings =
            details.findings !== undefined
              ? details.findings.map((finding) => {
                  const fp =
                    finding.fingerprint ?? `${finding.path}:${finding.line ?? 0}:${finding.title}`;
                  return {
                    fingerprint: fp,
                    path: finding.path,
                    line: finding.line,
                    endLine: finding.endLine ?? null,
                    severity: finding.severity,
                    category: finding.category,
                    blocker: finding.blocker,
                    confidence: finding.confidence,
                    title: finding.title,
                    explanation: finding.explanation,
                    ...(finding.impact === undefined ? {} : { impact: finding.impact }),
                    suggestion: finding.suggestion ?? null,
                    ...(finding.diffSnippet === undefined
                      ? {}
                      : { diffSnippet: finding.diffSnippet }),
                    ...(finding.agentPrompt === undefined
                      ? {}
                      : { agentPrompt: finding.agentPrompt }),
                    placement: finding.placement ?? ("inline" as const),
                    status: statusByFingerprint.get(fp) ?? ("open" as const),
                    commentId: finding.commentId ?? commentByFingerprint.get(fp) ?? null,
                  };
                })
              : prFindings
                  .filter((row) => headSha === null || row.reviewSha === headSha)
                  .map((row) => ({
                    fingerprint: row.fingerprint,
                    path: row.path,
                    line: row.line,
                    endLine: null,
                    severity: row.severity,
                    category: row.category,
                    blocker: row.blocker,
                    confidence: row.confidence,
                    title: row.title,
                    explanation: row.body,
                    suggestion: null,
                    placement: "inline" as const,
                    status: row.status,
                    commentId: row.commentId,
                  }));

          const secrets = details.secrets ?? [];
          const visible = normalizedFindings.filter((f) => f.placement !== "suppressed");
          const blockerCount = visible.filter((f) => f.blocker || f.severity === "critical").length;
          const bySeverity = {
            critical: visible.filter((f) => f.severity === "critical").length,
            high: visible.filter((f) => f.severity === "high").length,
            medium: visible.filter((f) => f.severity === "medium").length,
            low: visible.filter((f) => f.severity === "low").length,
            info: visible.filter((f) => f.severity === "info").length,
          };
          const categoryCounts = new Map<string, number>();
          for (const finding of visible) {
            categoryCounts.set(finding.category, (categoryCounts.get(finding.category) ?? 0) + 1);
          }
          const byCategory = [...categoryCounts.entries()]
            .map(([category, count]) => ({ category, count }))
            .toSorted((left, right) => right.count - left.count);
          const byStatus = {
            open: visible.filter((f) => f.status === "open").length,
            fixed: visible.filter((f) => f.status === "fixed" || f.status === "resolved").length,
            dismissed: visible.filter((f) => f.status === "dismissed").length,
          };
          const avgConfidence =
            visible.length === 0
              ? 0
              : Math.round(
                  (visible.reduce((sum, f) => sum + f.confidence, 0) / visible.length) * 100,
                ) / 100;

          const inferredVerdict =
            details.verdict ??
            (run.summary?.startsWith("needs_changes") || blockerCount > 0 || secrets.length > 0
              ? "needs_changes"
              : "ready_to_merge");

          const filePaths = details.filePaths ?? [
            ...new Set(normalizedFindings.map((finding) => finding.path)),
          ];
          const pull = Option.getOrUndefined(pullOption);
          const source = details.source ?? (run.prNumber !== null ? "pr" : "cli");
          const prUrl =
            repoFullName !== null && run.prNumber !== null
              ? `https://github.com/${repoFullName}/pull/${run.prNumber}`
              : null;

          return {
            id: run.id,
            installationId: run.installationId,
            repoId: run.repoId,
            repoFullName,
            prNumber: run.prNumber,
            prUrl,
            source,
            status: run.status,
            verdict: inferredVerdict,
            title:
              details.title ??
              pull?.title ??
              (run.prNumber !== null ? `Pull Request #${run.prNumber}` : "CLI Local Review"),
            author: details.author ?? pull?.author ?? null,
            headSha,
            headRef: details.headRef ?? pull?.headRef ?? null,
            baseRef: details.baseRef ?? pull?.baseRef ?? null,
            incremental: details.incremental ?? false,
            sensitivity: details.sensitivity ?? null,
            model: run.model,
            summary: run.summary,
            durationMillis: run.durationMillis,
            createdAt: run.createdAt.toISOString(),
            metrics: {
              reviewedFiles: details.reviewedFiles ?? filePaths.length,
              additions: details.additions ?? pull?.additions ?? 0,
              deletions: details.deletions ?? pull?.deletions ?? 0,
              totalFindings: visible.length,
              blockerCount,
              secretCount: secrets.length,
              resolvedSinceLastCount: details.fixed ?? details.resolvedTitles?.length ?? 0,
              avgConfidence,
              bySeverity,
              byCategory,
              byStatus,
            },
            filePaths,
            omittedFiles: details.omittedFiles ?? [],
            guidelinesApplied: details.guidelinesApplied ?? [],
            ...(details.memoriesApplied === undefined
              ? {}
              : { memoriesApplied: details.memoriesApplied }),
            ...(details.contextSummary === undefined
              ? {}
              : { contextSummary: details.contextSummary }),
            ...(details.usage === undefined ? {} : { usage: details.usage }),
            resolvedTitles: details.resolvedTitles ?? [],
            secrets,
            findings: normalizedFindings,
          };
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/installations/:id/reviews/:reviewId/rerun",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(ReviewParams);
          const input = yield* body(RerunReviewInput);
          const runOption = yield* store.getRun(params.id, params.reviewId);
          if (Option.isNone(runOption) || runOption.value.kind !== "review") {
            return yield* new NotFoundError({ entity: "review", id: params.reviewId });
          }
          const run = runOption.value;
          if (run.repoId === null || run.prNumber === null) {
            return yield* new InvalidInputError({
              message: "Only pull request reviews can be rerun from the dashboard",
            });
          }
          const repository = yield* tenancy.getRepository(run.repoId);
          if (Option.isNone(repository) || repository.value.installationId !== params.id) {
            return yield* new NotFoundError({ entity: "repository", id: String(run.repoId) });
          }
          const scope = {
            installationId: params.id,
            repoId: repository.value.id,
            owner: repository.value.owner,
            repo: repository.value.name,
            number: run.prNumber,
          };
          const queued = yield* queue.enqueue(
            { _tag: "ReviewPullRequest", ...scope, mode: input.mode, trigger: "command" },
            { dedupeKey: `dashboard-rerun:${scope.repoId}:${scope.number}` },
          );
          if (!queued && (yield* queue.isPullClosed(scope))) {
            return yield* new InvalidInputError({
              message: `Pull request #${scope.number} is closed and cannot be reviewed again`,
            });
          }
          return { queued, mode: input.mode, prNumber: scope.number };
        }),
        202,
      ),
    );

    yield* router.add(
      "PATCH",
      "/api/installations/:id/reviews/:reviewId/findings/:fingerprint",
      respond(
        Effect.gen(function* () {
          const { params } = yield* authorize(ReviewFindingParams);
          const input = yield* body(UpdateFindingStatusInput);
          const runOption = yield* store.getRun(params.id, params.reviewId);
          if (Option.isNone(runOption) || runOption.value.kind !== "review") {
            return yield* new NotFoundError({ entity: "review", id: params.reviewId });
          }
          const run = runOption.value;
          if (
            run.repoId === null ||
            run.prNumber === null ||
            store.setStatusByFingerprint === undefined
          ) {
            return yield* new NotFoundError({ entity: "finding", id: params.fingerprint });
          }
          const updated = yield* store.setStatusByFingerprint(
            { repoId: run.repoId, number: run.prNumber },
            params.fingerprint,
            input.status,
          );
          if (!updated) {
            return yield* new NotFoundError({ entity: "finding", id: params.fingerprint });
          }
          return { updated: true, status: input.status };
        }),
      ),
    );
  }),
);
