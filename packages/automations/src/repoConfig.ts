import { REPO_CONFIG_PATH, type RepoConfig, resolveRepoConfig } from "@cucabot/config";
import type { GitHubClient, RepoCoordinates } from "@cucabot/github";
import type { InstallationSettings } from "@cucabot/tenancy";
import { Effect, Option, Schema } from "effect";

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/**
 * Loads the effective repository config: defaults ← org settings ←
 * `.cucabot.json` read from `ref`. Invalid files are reported and ignored.
 */
export const loadRepoConfig = (
  client: GitHubClient,
  coordinates: RepoCoordinates,
  ref: string,
  settings: InstallationSettings,
  readFailure: "retry" | "use-defaults" = "use-defaults",
) =>
  Effect.gen(function* () {
    const raw = yield* client.getFileContent(coordinates, REPO_CONFIG_PATH, ref).pipe(
      Effect.catchIf(
        () => readFailure === "use-defaults",
        () => Effect.succeed(Option.none<string>()),
      ),
    );
    const repoLayer = Option.flatMap(raw, (text) => parseJson(text));
    if (Option.isSome(raw) && Option.isNone(repoLayer)) {
      yield* Effect.logWarning(
        `Ignoring invalid ${REPO_CONFIG_PATH} in ${coordinates.owner}/${coordinates.repo}`,
      );
    }
    const layers = [settings.defaults ?? {}, Option.getOrElse(repoLayer, () => ({}))];
    return yield* resolveRepoConfig(layers).pipe(
      Effect.catchTag("InvalidRepoConfigError", (error) =>
        Effect.logWarning(`Invalid repository config, using org defaults: ${error.message}`).pipe(
          Effect.andThen(resolveRepoConfig([settings.defaults ?? {}])),
        ),
      ),
    );
  }) satisfies Effect.Effect<RepoConfig, unknown>;
