import { describe, expect, test } from "bun:test";
import { Entitlements, PlanLimitError, type QuotaBucket } from "@cucabot/billing";
import { Credentials, type ResolvedCredential } from "@cucabot/credentials";
import { Effect, Layer, Option } from "effect";
import { Models } from "../src/index.ts";

const credential = (id: string): ResolvedCredential => ({
  id,
  provider: "openai",
  token: Option.none(),
  baseUrl: Option.none(),
  options: {},
  reviewModel: "big",
  fastModel: "small",
  variants: {},
});

const run = (id: string, overQuota: boolean) => {
  const checked: Array<QuotaBucket> = [];
  const layer = Models.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Credentials, { resolve: () => Effect.succeed(credential(id)) }),
        Layer.mock(Entitlements, {
          hasFeature: () => Effect.succeed(true),
          checkQuota: (installationId, bucket) => {
            checked.push(bucket);
            return overQuota
              ? Effect.fail(
                  new PlanLimitError({
                    installationId,
                    limit: "hostedModelRunsPerMonth",
                    current: 100,
                    allowed: 100,
                    currentPlan: "plus",
                    message: "Hosted model runs per billing period limit reached (100/100).",
                  }),
                )
              : Effect.void;
          },
        }),
      ),
    ),
  );
  const result = Effect.runPromise(
    Effect.gen(function* () {
      const models = yield* Models;
      return yield* models.forInstallation(7, "review");
    }).pipe(Effect.result, Effect.provide(layer)),
  );
  return { checked, result };
};

describe("hosted model allowance", () => {
  test("a stored credential never touches the hosted allowance", async () => {
    const { checked, result } = run("c1", true);
    const outcome = await result;
    expect(outcome._tag).toBe("Success");
    expect(checked).toEqual([]);
  });

  test("the fallback model is checked against the hosted allowance", async () => {
    const { checked, result } = run("env", false);
    expect((await result)._tag).toBe("Success");
    expect(checked).toEqual(["hostedModel"]);
  });

  test("an exhausted allowance asks for the installation's own key", async () => {
    const { result } = run("env", true);
    const outcome = await result;
    expect(outcome._tag).toBe("Failure");
    if (outcome._tag === "Failure") {
      expect(outcome.failure._tag).toBe("CredentialError");
      expect(outcome.failure.message).toContain("Add your own model key");
    }
  });
});
