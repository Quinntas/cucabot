import { SecretInput } from "@cucabot/contract";
import { InstallationSettings } from "@cucabot/tenancy";
import { Effect, Layer, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { respond } from "../respond.ts";
import {
  InstallationParams,
  SecretParams,
  RepoScopeQuery,
  body,
  newlyEnabledGatedFeatures,
  changedSettingPaths,
  secretFeatureFor,
  makeApiContext,
} from "./shared.ts";

/** Scoped org/repo settings and encrypted secrets. */
export const SettingsRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const {
      router,
      tenancy,
      entitlements,
      queue,
      authorize,
      requireRepoIn,
      scopedSettingsView,
      audit,
    } = yield* makeApiContext;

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
          const { session, params } = yield* authorize(InstallationParams, "admin");
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          const settings = yield* body(InstallationSettings);
          yield* requireRepoIn(params.id, query.repoId);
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
          const changed = changedSettingPaths(previous, settings);
          if (changed.length > 0) {
            yield* audit(session, {
              installationId: params.id,
              repoId: query.repoId,
              action: "settings.update",
              details: { changed: changed.slice(0, 50) },
            });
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
          const { session, params } = yield* authorize(SecretParams, "admin");
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          const { value } = yield* body(SecretInput);
          yield* requireRepoIn(params.id, query.repoId);
          const feature = secretFeatureFor(params.name);
          if (feature !== undefined) {
            yield* entitlements.requireFeature(params.id, feature);
          }
          yield* tenancy.putSecret(params.id, params.name, Redacted.make(value), query.repoId);
          yield* audit(session, {
            installationId: params.id,
            repoId: query.repoId,
            action: "secret.set",
            target: params.name,
          });
          return { saved: params.name };
        }),
      ),
    );

    yield* router.add(
      "DELETE",
      "/api/installations/:id/secrets/:name",
      respond(
        Effect.gen(function* () {
          const { session, params } = yield* authorize(SecretParams, "admin");
          const query = yield* HttpServerRequest.schemaSearchParams(RepoScopeQuery);
          yield* requireRepoIn(params.id, query.repoId);
          yield* tenancy.deleteSecret(params.id, params.name, query.repoId);
          yield* audit(session, {
            installationId: params.id,
            repoId: query.repoId,
            action: "secret.delete",
            target: params.name,
          });
          return { deleted: true };
        }),
      ),
    );
  }),
);
