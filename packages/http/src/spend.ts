import type { RepoConfig } from "@cucabot/config";
import { Insights, spendDecision, spendStatus } from "@cucabot/insights";
import { Models, type ModelTier } from "@cucabot/llm";
import { Tenancy } from "@cucabot/tenancy";
import { Effect, Schema } from "effect";

/** LLM work is paused because the installation's monthly spend cap is reached. */
export class SpendCapError extends Schema.TaggedError<SpendCapError>()("SpendCapError", {
  message: Schema.String,
}) {}

/**
 * Model lookup that honors the monthly spend cap, the same way background jobs do:
 * over the cap, `downgrade` uses the fast model and `pause` refuses the request.
 */
export const makeGatedModels = Effect.gen(function* () {
  const models = yield* Models;
  const tenancy = yield* Tenancy;
  const insights = yield* Insights;
  return (installationId: number, tier: ModelTier, config: RepoConfig, repoId?: number) =>
    Effect.gen(function* () {
      const spend = (yield* tenancy.settings(installationId)).spend;
      const decision =
        spend === undefined
          ? ({ _tag: "Use", tier } as const)
          : spendDecision(spendStatus(yield* insights.monthlySpend(installationId), spend), tier);
      if (decision._tag === "Pause") {
        return yield* new SpendCapError({ message: decision.message });
      }
      return yield* models.forInstallation(
        installationId,
        decision.tier,
        decision.tier === "review" ? config.models.review : config.models.fast,
        repoId,
      );
    });
});
