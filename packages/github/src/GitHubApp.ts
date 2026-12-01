import { AppConfig } from "@cucabot/config";
import { Cache, Clock, Context, Duration, Effect, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { type GitHubClient, makeGitHubClient } from "./client.ts";
import { GitHubError } from "./errors.ts";
import { signAppJwt } from "./jwt.ts";
import { makeRest } from "./rest.ts";
import { InstallationToken } from "./schemas.ts";

export class GitHubApp extends Context.Service<
  GitHubApp,
  {
    /** Client authenticated as the App itself (JWT). */
    readonly app: GitHubClient;
    /** Client authenticated as an installation; tokens are cached and refreshed. */
    forInstallation(installationId: number): GitHubClient;
    /** Client acting on behalf of a signed-in user. */
    forUser(token: Redacted.Redacted): GitHubClient;
    /** Raw installation token, used for authenticated git operations. */
    installationToken(installationId: number): Effect.Effect<Redacted.Redacted, GitHubError>;
  }
>()("@cucabot/github/GitHubApp") {
  static readonly layerNoDeps = Layer.effect(
    GitHubApp,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const http = yield* HttpClient.HttpClient;
      const { apiUrl, appId, privateKey } = config.github;

      const appJwt = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        return yield* Effect.try({
          try: () =>
            Redacted.make(signAppJwt(appId, Redacted.value(privateKey), Math.floor(now / 1000))),
          catch: (cause) =>
            new GitHubError({
              method: "SIGN",
              path: "/app",
              message: `Unable to sign the GitHub App JWT: ${String(cause)}`,
            }),
        });
      });

      const app = makeGitHubClient(makeRest(http, apiUrl, appJwt));
      const appRest = makeRest(http, apiUrl, appJwt);

      // Installation tokens live 60 minutes; refresh well before expiry.
      const tokens = yield* Cache.make({
        capacity: 10_000,
        timeToLive: Duration.minutes(50),
        lookup: (installationId: number) =>
          appRest
            .json(InstallationToken, {
              method: "POST",
              path: `/app/installations/${installationId}/access_tokens`,
            })
            .pipe(Effect.map((result) => Redacted.make(result.token))),
      });

      const installationToken = (installationId: number) => Cache.get(tokens, installationId);

      const forInstallation = (installationId: number) =>
        makeGitHubClient(makeRest(http, apiUrl, installationToken(installationId)));

      const forUser = (token: Redacted.Redacted) =>
        makeGitHubClient(makeRest(http, apiUrl, Effect.succeed(token)));

      return GitHubApp.of({ app, forInstallation, forUser, installationToken });
    }),
  );

  static readonly layer = GitHubApp.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}
