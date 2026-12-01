import { Auth } from "@cucabot/auth";
import {
  AccountCredentialInput,
  AddMemberInput,
  AgentRunKind,
  ApiKeyCredentialInput,
  CopyBulkInput,
  CopyTargetInput,
  CreateGuidelineInput,
  MemoryPatch,
  ProviderId,
  SecretInput,
  SetRepositoryEnabledInput,
  SharedRuleModeInput,
  UpdateGuidelineInput,
  UpdateMemberRoleInput,
} from "@cucabot/contract";
import { InvalidInputError, NotFoundError } from "@cucabot/core";
import { Credentials } from "@cucabot/credentials";
import { GitHubApp } from "@cucabot/github";
import { Guidelines } from "@cucabot/guidelines";
import { Insights } from "@cucabot/insights";
import { JobQueue } from "@cucabot/jobs";
import { Memories } from "@cucabot/memory";
import { InstallationSettings, SecretName, Tenancy } from "@cucabot/tenancy";
import { Clock, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { currentUser } from "./auth.ts";
import { respond } from "./respond.ts";

const InstallationParams = Schema.Struct({ id: Schema.NumberFromString });
const CredentialParams = Schema.Struct({
  id: Schema.NumberFromString,
  credentialId: Schema.String,
});
const MemoryParams = Schema.Struct({ id: Schema.NumberFromString, memoryId: Schema.String });
const GuidelineParams = Schema.Struct({ id: Schema.NumberFromString, guidelineId: Schema.String });
const MemberParams = Schema.Struct({ id: Schema.NumberFromString, userId: Schema.String });
const InviteParams = Schema.Struct({ id: Schema.NumberFromString, inviteId: Schema.String });
const SecretParams = Schema.Struct({ id: Schema.NumberFromString, name: SecretName });
const RepositoryParams = Schema.Struct({
  id: Schema.NumberFromString,
  repoId: Schema.NumberFromString,
});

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

/** REST API for the dashboard: installations, repositories, credentials, settings, guidelines, memory, members, insights. */
export const ApiRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    const auth = yield* Auth;
    const tenancy = yield* Tenancy;
    const credentials = yield* Credentials;
    const memories = yield* Memories;
    const guidelines = yield* Guidelines;
    const insights = yield* Insights;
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
                    .pipe(Effect.orElseSucceed(() => []));
                  yield* tenancy.upsertRepositories(
                    installation.id,
                    repos.map((repo) => ({
                      id: repo.id,
                      owner: repo.owner.login,
                      name: repo.name,
                      defaultBranch: repo.default_branch,
                      private: repo.private,
                    })),
                  );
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
          return yield* insights.overview(
            params.id,
            Math.min(365, Math.max(1, query.days ?? 30)),
            query.repoId,
          );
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
          return yield* insights.recentRuns(
            params.id,
            query.kind,
            Math.min(200, query.limit ?? 50),
            query.repoId,
          );
        }),
      ),
    );
  }),
);
