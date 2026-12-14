import { isSuperAdmin } from "@cucabot/config";
import { SetRepositoryEnabledInput } from "@cucabot/contract";
import { InvalidInputError, NotFoundError } from "@cucabot/core";
import type { GitHubClient, Installation } from "@cucabot/github";
import { Effect, Layer, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { respond } from "../respond.ts";
import {
  InstallationParams,
  RepositoryParams,
  GraphQuery,
  body,
  makeApiContext,
} from "./shared.ts";

type OrgRole = "admin" | "member";

/**
 * Every installation a signed-in user belongs to: the ones `/user/installations`
 * lists, plus the App's installation on each organisation the user is an active
 * member of. GitHub lists an org installation under `/user/installations` only
 * when the user can reach one of its repositories, so without the membership
 * lookup org members without repository access would never see their org.
 * Lookup failures fail the sync rather than shrink the list, since the result
 * replaces the user's memberships. `orgRoles` maps an organisation's account id
 * to the user's role there.
 */
export const discoverInstallations = (
  user: Pick<GitHubClient, "listUserInstallations" | "listUserOrgMemberships">,
  app: Pick<GitHubClient, "getOrgInstallation">,
) =>
  Effect.gen(function* () {
    const listed = yield* user.listUserInstallations();
    const memberships = yield* user.listUserOrgMemberships();
    const active = memberships.filter((membership) => membership.state === "active");
    const listedAccounts = new Set(listed.map((installation) => installation.account.id));
    const found = yield* Effect.forEach(
      active.filter((membership) => !listedAccounts.has(membership.organization.id)),
      (membership) => app.getOrgInstallation(membership.organization.login),
      { concurrency: 4 },
    );
    const installations = new Map<number, Installation>();
    for (const installation of [...listed, ...found.flatMap(Option.toArray)]) {
      installations.set(installation.id, installation);
    }
    const orgRoles = new Map<number, OrgRole>(
      active.map((membership) => [
        membership.organization.id,
        membership.role === "admin" ? "admin" : "member",
      ]),
    );
    return { installations: [...installations.values()], orgRoles };
  });

/** Session, installations, repositories, and the code graph. */
export const InstallationRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const {
      router,
      appConfig,
      auth,
      tenancy,
      entitlements,
      graph,
      github,
      queue,
      user,
      authorize,
      audit,
    } = yield* makeApiContext;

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
          const { installations, orgRoles } = yield* discoverInstallations(client, github.app);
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
                const knownOrgRole = orgRoles.get(installation.account.id);
                const role =
                  installation.account.type === "Organization"
                    ? (knownOrgRole ??
                      (yield* client
                        .getOrgMembershipRole(installation.account.login)
                        .pipe(Effect.orElseSucceed(() => "member" as const))))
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
          const { session, params } = yield* authorize(RepositoryParams, "admin");
          const input = yield* body(SetRepositoryEnabledInput);
          const existing = yield* tenancy.getRepository(params.repoId);
          if (Option.isNone(existing) || existing.value.installationId !== params.id) {
            return yield* new NotFoundError({ entity: "repository", id: String(params.repoId) });
          }
          if (input.enabled && !existing.value.enabled) {
            yield* entitlements.checkRepoLimit(params.id);
          }
          yield* tenancy.setRepositoryEnabled(params.id, params.repoId, input.enabled);
          if (input.enabled !== existing.value.enabled) {
            yield* audit(session, {
              installationId: params.id,
              repoId: params.repoId,
              action: input.enabled ? "repository.enable" : "repository.disable",
              target: `${existing.value.owner}/${existing.value.name}`,
            });
          }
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
            unsupportedLanguages: existing.value.unsupportedLanguages,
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
  }),
);
