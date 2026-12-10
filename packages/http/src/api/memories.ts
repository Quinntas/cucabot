import { CopyBulkInput, CopyTargetInput, CreateMemoryInput, MemoryPatch } from "@cucabot/contract";
import { InvalidInputError, NotFoundError } from "@cucabot/core";
import { Effect, Layer, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { respond } from "../respond.ts";
import {
  InstallationParams,
  MemoryParams,
  RepoScopeQuery,
  body,
  makeApiContext,
} from "./shared.ts";

/** Review memory management and cross-repo copy. */
export const MemoryRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const { router, tenancy, entitlements, memories, authorize } = yield* makeApiContext;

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
  }),
);
