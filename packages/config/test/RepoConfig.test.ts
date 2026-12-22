import { describe, expect, test } from "bun:test";
import { RepoConfig } from "@cucabot/contract";
import { Effect, Schema } from "effect";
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
    expect(config.reviews.onPush).toBe(false);
    expect(config.agents.ciFixer).toBe(true);
  });

  test("resolveRepoConfig rejects invalid values", async () => {
    const result = await Effect.runPromise(
      Effect.result(resolveRepoConfig([{ reviews: { sensitivity: "extreme" } }])),
    );
    expect(result._tag).toBe("Failure");
  });

  test("review limits default sensibly, can be overridden and reject negatives", async () => {
    expect(defaultRepoConfig.reviews.maxTotalLines).toBe(50_000);
    expect(defaultRepoConfig.reviews.maxComments).toBe(10);
    expect(defaultRepoConfig.reviews.suppressRepeated).toBe(true);
    const config = await Effect.runPromise(
      resolveRepoConfig([
        // `maxFiles` is a removed setting that saved settings can still hold.
        { reviews: { maxFiles: 300, maxTotalLines: 9_000 } },
        { reviews: { maxComments: 0 } },
      ]),
    );
    expect(config.reviews).not.toHaveProperty("maxFiles");
    expect(config.reviews.maxTotalLines).toBe(9_000);
    expect(config.reviews.maxComments).toBe(0);
    expect(config.reviews.maxFileLines).toBe(5_000);
    const negative = await Effect.runPromise(
      Effect.result(resolveRepoConfig([{ reviews: { maxTotalLines: -1 } }])),
    );
    expect(negative._tag).toBe("Failure");
  });
});

describe("split suggestion setting", () => {
  test("is on by default and can be turned off", () => {
    expect(defaultRepoConfig.routing.splitNudge).toBe(true);
    expect(
      Schema.decodeUnknownSync(RepoConfig)({ routing: { splitNudge: false } }).routing.splitNudge,
    ).toBe(false);
  });
});
