import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { defaultRepoConfig, mergeLayers, resolveRepoConfig } from "../src/index.ts";

describe("RepoConfig", () => {
  test("defaults decode from an empty object", () => {
    expect(defaultRepoConfig.reviews.auto).toBe(true);
    expect(defaultRepoConfig.reviews.sensitivity).toBe("medium");
    expect(defaultRepoConfig.summary.level).toBe("basic");
    expect(defaultRepoConfig.guidelines.autoDetect).toEqual(["**/REVIEW.md"]);
    expect(defaultRepoConfig.agents.ciFixer).toBe(false);
  });

  test("later layers win and arrays are replaced", () => {
    expect(
      mergeLayers([
        { reviews: { auto: false, skipFiles: ["a"] } },
        { reviews: { skipFiles: ["b"] } },
      ]),
    ).toEqual({ reviews: { auto: false, skipFiles: ["b"] } });
  });

  test("resolveRepoConfig fills missing keys", async () => {
    const config = await Effect.runPromise(
      resolveRepoConfig([{ reviews: { sensitivity: "high" } }, { agents: { ciFixer: true } }]),
    );
    expect(config.reviews.sensitivity).toBe("high");
    expect(config.reviews.onPush).toBe(true);
    expect(config.agents.ciFixer).toBe(true);
  });

  test("resolveRepoConfig rejects invalid values", async () => {
    const result = await Effect.runPromise(
      Effect.result(resolveRepoConfig([{ reviews: { sensitivity: "extreme" } }])),
    );
    expect(result._tag).toBe("Failure");
  });
});
