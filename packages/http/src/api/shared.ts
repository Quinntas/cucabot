import { Auth } from "@cucabot/auth";
import { Entitlements } from "@cucabot/billing";
import { CodeGraph } from "@cucabot/code-graph";
import { AppConfig } from "@cucabot/config";
import {
  AgentRunKind,
  ApprovalDecisionView,
  ConnectProviderId,
  DependencyFindingView,
  LlmUsageView,
  MergeRiskView,
  type PlanFeatureKey,
  ReviewOmittedFile,
} from "@cucabot/contract";
import { connectCookieName, Credentials } from "@cucabot/credentials";
import { GitHubApp } from "@cucabot/github";
import { Guidelines } from "@cucabot/guidelines";
import { Insights } from "@cucabot/insights";
import { JobQueue } from "@cucabot/jobs";
import { Models } from "@cucabot/llm";
import { Memories } from "@cucabot/memory";
import { Reviewer, ReviewStore } from "@cucabot/review";
import {
  type AuditEntryInput,
  AuditLog,
  InstallationSettings,
  SecretName,
  Tenancy,
} from "@cucabot/tenancy";
import { NotFoundError } from "@cucabot/core";
import { Effect, Option, Predicate, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { currentUser } from "../auth.ts";

export const InstallationParams = Schema.Struct({ id: Schema.NumberFromString });
export const CredentialParams = Schema.Struct({
  id: Schema.NumberFromString,
  credentialId: Schema.String,
});
export const ConnectCallbackParams = Schema.Struct({ provider: ConnectProviderId });
export const LinkedAccountParams = Schema.Struct({
  provider: Schema.Literals(["github", "google"]),
});

/** Connect-flow cookies are only ever read by the callback routes below `/api/connect`. */
export const CONNECT_COOKIE_PATH = "/api/connect";

export const clearConnectCookie = (provider: ConnectProviderId) =>
  HttpServerResponse.expireCookieUnsafe(connectCookieName(provider), {
    path: CONNECT_COOKIE_PATH,
  });

export const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

/** Pure: a minimal page for connect callbacks that can't be tied to an installation. */
export const connectErrorPage = (message: string, homeUrl: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connection failed</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5;color:#111;background:#fff}@media (prefers-color-scheme:dark){body{color:#eee;background:#111}a{color:#8ab4ff}}</style></head><body><h1>Connection failed</h1><p>${escapeHtml(message)}</p><p><a href="${escapeHtml(homeUrl)}">Back to the dashboard</a></p></body></html>`;

export const htmlPage = (body: string, status: number) =>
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

export const MemoryParams = Schema.Struct({ id: Schema.NumberFromString, memoryId: Schema.String });
export const GuidelineParams = Schema.Struct({
  id: Schema.NumberFromString,
  guidelineId: Schema.String,
});
export const MemberParams = Schema.Struct({ id: Schema.NumberFromString, userId: Schema.String });
export const InviteParams = Schema.Struct({ id: Schema.NumberFromString, inviteId: Schema.String });
export const SecretParams = Schema.Struct({ id: Schema.NumberFromString, name: SecretName });
export const RepositoryParams = Schema.Struct({
  id: Schema.NumberFromString,
  repoId: Schema.NumberFromString,
});
export const ReviewParams = Schema.Struct({
  id: Schema.NumberFromString,
  reviewId: Schema.String,
});
export const ReviewFindingParams = Schema.Struct({
  id: Schema.NumberFromString,
  reviewId: Schema.String,
  fingerprint: Schema.String,
});

export const StoredFindingDetail = Schema.Struct({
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
  evidence: Schema.optionalKey(Schema.String),
});

export const StoredSecretDetail = Schema.Struct({
  path: Schema.String,
  line: Schema.Number,
  title: Schema.String,
  preview: Schema.String,
});

export const StoredReviewDetails = Schema.Struct({
  source: Schema.optionalKey(Schema.Literals(["pr", "cli", "dry_run"])),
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
  risk: Schema.optionalKey(MergeRiskView),
  approval: Schema.optionalKey(ApprovalDecisionView),
  dependencyFindings: Schema.optionalKey(Schema.Array(DependencyFindingView)),
  fixAllPrompt: Schema.optionalKey(Schema.String),
});
export const decodeStoredReviewDetails = Schema.decodeUnknownOption(StoredReviewDetails);

export const RepoScopeQuery = Schema.Struct({
  repoId: Schema.optionalKey(Schema.NumberFromString),
});
export const InsightsQuery = Schema.Struct({
  days: Schema.optionalKey(Schema.NumberFromString),
  repoId: Schema.optionalKey(Schema.NumberFromString),
});
export const AuditLogQuery = Schema.Struct({
  limit: Schema.optionalKey(Schema.NumberFromString),
  before: Schema.optionalKey(Schema.String),
});
export const DeliveryParams = Schema.Struct({
  id: Schema.NumberFromString,
  deliveryId: Schema.NumberFromString,
});

export const RunsQuery = Schema.Struct({
  kind: Schema.optionalKey(AgentRunKind),
  limit: Schema.optionalKey(Schema.NumberFromString),
  repoId: Schema.optionalKey(Schema.NumberFromString),
});
export const GraphQuery = Schema.Struct({
  q: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.NumberFromString),
});

export const body = <A>(schema: Schema.Codec<A, unknown>) =>
  HttpServerRequest.schemaBodyJson(schema);

export const REMAP_WINDOW_MILLIS = 10 * 60 * 1000;
export const REMAP_LIMIT = 3;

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

export const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};

export const enabledGatedFeatures = (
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

/** The plan feature a secret belongs to; `undefined` when no plan gates it. */
export const secretFeatureFor = (name: SecretName): PlanFeatureKey | undefined => {
  switch (name) {
    case "jira_token":
      return "jiraIntegration";
    case "clickup_token":
      return "clickupIntegration";
    case "notion_token":
      return "notionIntegration";
    case "slack_webhook_url":
      return "slackDigest";
    case "web_search_key":
    case "mcp_token_1":
    case "mcp_token_2":
    case "mcp_token_3":
    case "mcp_token_4":
    case "mcp_token_5":
      return undefined;
  }
};

const flattenSettings = (
  value: unknown,
  prefix: string,
  depth: number,
  into: Map<string, string>,
): void => {
  if (depth > 0 && Predicate.isObject(value) && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenSettings(child, prefix === "" ? key : `${prefix}.${key}`, depth - 1, into);
    }
    return;
  }
  if (prefix !== "") {
    into.set(prefix, JSON.stringify(value));
  }
};

/** Pure: dotted paths of the settings an update changed (three levels deep, sorted). */
export const changedSettingPaths = (previous: unknown, next: unknown): ReadonlyArray<string> => {
  const before = new Map<string, string>();
  const after = new Map<string, string>();
  flattenSettings(previous, "", 3, before);
  flattenSettings(next, "", 3, after);
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((path) => before.get(path) !== after.get(path))
    .toSorted();
};

/** Services and request helpers every dashboard route group shares. */
export const makeApiContext = Effect.gen(function* () {
  const auditLog = yield* AuditLog;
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

  /**
   * Fails with NotFoundError unless the repo belongs to the path installation. Repo-
   * scoped queries (`?repoId=`) must call this: a member of one installation could
   * otherwise read or change another installation's repo settings and secrets.
   */
  const requireRepoIn = (installationId: number, repoId: number | undefined) =>
    Effect.gen(function* () {
      if (repoId === undefined) {
        return;
      }
      const repository = yield* tenancy.getRepository(repoId);
      if (Option.isNone(repository) || repository.value.installationId !== installationId) {
        return yield* new NotFoundError({ entity: "repository", id: String(repoId) });
      }
    });

  const scopedSettingsView = (installationId: number, repoId: number | undefined) =>
    Effect.gen(function* () {
      yield* requireRepoIn(installationId, repoId);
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

  /**
   * Best effort: a change that already succeeded isn't failed because its audit
   * entry couldn't be written; the failure is logged instead.
   */
  const audit = (
    session: { readonly userId: string; readonly name: string },
    entry: Omit<AuditEntryInput, "actor">,
  ) =>
    auditLog
      .record({ ...entry, actor: { userId: session.userId, name: session.name } })
      .pipe(Effect.catch((error) => Effect.logWarning("Could not write audit log entry", error)));

  return {
    router,
    appConfig,
    auth,
    tenancy,
    entitlements,
    credentials,
    memories,
    guidelines,
    insights,
    models,
    reviewer,
    store,
    graph,
    github,
    queue,
    remapHistory,
    user,
    authorize,
    requireRepoIn,
    scopedSettingsView,
    audit,
    auditLog,
  };
});
