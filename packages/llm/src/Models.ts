import type { AuthError, VaultError } from "@cucabot/auth";
import { Entitlements } from "@cucabot/billing";
import {
  CredentialError,
  Credentials,
  isHostedFallback,
  parseModelSpec,
  type ResolvedCredential,
} from "@cucabot/credentials";
import type { DbError } from "@cucabot/db";
import { Context, Effect, Layer, Option } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { fromLanguageModel, type Llm, makeLanguageModel } from "./Llm.ts";
import { resolveVariant } from "./variants.ts";

export type ModelTier = "review" | "fast";

export type ModelFailure = CredentialError | DbError | VaultError | AuthError;

/** Pure: picks the model name for a tier, honouring a repo-level override. */
export const chooseModel = (
  credential: ResolvedCredential,
  tier: ModelTier,
  override: Option.Option<string>,
): string =>
  Option.match(override, {
    onNone: () => (tier === "review" ? credential.reviewModel : credential.fastModel),
    onSome: (spec) => parseModelSpec(spec).model,
  });

export class Models extends Context.Service<
  Models,
  {
    /**
     * Resolves an `Llm` for an installation (and optional `repoId`). `override` is a
     * `provider:model` or bare model spec from the repository config.
     */
    forInstallation(
      installationId: number,
      tier: ModelTier,
      override?: string,
      repoId?: number,
    ): Effect.Effect<Llm, ModelFailure>;
  }
>()("@cucabot/llm/Models") {
  static readonly layerNoDeps = Layer.effect(
    Models,
    Effect.gen(function* () {
      const credentials = yield* Credentials;
      const entitlements = yield* Entitlements;
      const http = yield* HttpClient.HttpClient;

      const forInstallation = Effect.fn("Models.forInstallation")(function* (
        installationId: number,
        tier: ModelTier,
        override?: string,
        repoId?: number,
      ) {
        const overrideSpec = Option.fromNullishOr(override);
        const provider = Option.flatMap(overrideSpec, (spec) => parseModelSpec(spec).provider);
        const allowFallback = yield* entitlements.hasFeature(installationId, "hostedFallbackModel");
        const credential = yield* credentials.resolve(
          installationId,
          Option.getOrUndefined(provider),
          repoId,
          { allowFallback },
        );
        if (isHostedFallback(credential)) {
          // The operator pays for the hosted model, so it has its own monthly allowance.
          yield* entitlements.checkQuota(installationId, "hostedModel").pipe(
            Effect.catchTag("PlanLimitError", (error) =>
              Effect.fail(
                new CredentialError({
                  message: `${error.message} Add your own model key in Models to keep going.`,
                }),
              ),
            ),
          );
        }
        const model = chooseModel(credential, tier, overrideSpec);
        const variant = resolveVariant(credential.provider, model, credential.variants[tier]);
        const languageModel = yield* makeLanguageModel(credential, model, variant).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        return fromLanguageModel(languageModel, credential.provider, model, {
          fastMode: variant.fastMode === true,
        });
      });

      return Models.of({ forInstallation });
    }),
  );

  static readonly layer = Models.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}
