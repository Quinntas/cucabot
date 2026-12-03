import { describe, expect, test } from "bun:test";
import type { ResolvedCredential } from "@cucabot/credentials";
import { Effect, Option, Schema } from "effect";
import {
  addUsage,
  chooseModel,
  diffUsage,
  EMPTY_USAGE,
  endpointFor,
  estimateUsageCostUsd,
  scriptedLlm,
  vertexUrl,
} from "../src/index.ts";

const credential = (overrides: Partial<ResolvedCredential>): ResolvedCredential => ({
  id: "c1",
  provider: "openai",
  token: Option.none(),
  baseUrl: Option.none(),
  options: {},
  reviewModel: "big",
  fastModel: "small",
  ...overrides,
});

describe("endpoints", () => {
  test("official endpoints per provider", () => {
    expect(endpointFor(credential({ provider: "github-models" }))).toEqual({
      api: "openai-compatible",
      url: "https://models.github.ai/inference",
    });
    expect(endpointFor(credential({ provider: "anthropic" })).api).toBe("anthropic");
    expect(
      endpointFor(credential({ provider: "openai", baseUrl: Option.some("http://proxy") })).url,
    ).toBe("http://proxy");
  });

  test("vertex uses the project and location", () => {
    expect(vertexUrl("proj", "us-central1")).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1beta1/projects/proj/locations/us-central1/endpoints/openapi",
    );
    expect(vertexUrl("proj", "global")).toContain("https://aiplatform.googleapis.com/");
  });

  test("chooseModel honours tiers and overrides", () => {
    expect(chooseModel(credential({}), "review", Option.none())).toBe("big");
    expect(chooseModel(credential({}), "fast", Option.none())).toBe("small");
    expect(chooseModel(credential({}), "fast", Option.some("openai:custom"))).toBe("custom");
  });
});

describe("scriptedLlm", () => {
  test("decodes scripted objects through the schema", async () => {
    const llm = scriptedLlm(() => ({ answer: 42 }));
    const value = await Effect.runPromise(
      llm.generateObject({
        name: "x",
        system: "",
        prompt: "",
        schema: Schema.Struct({ answer: Schema.Number }),
      }),
    );
    expect(value.answer).toBe(42);
  });
});

describe("usage tracking & cost estimation", () => {
  test("estimates cached token savings and diffs usage snapshots", () => {
    const uncached = estimateUsageCostUsd("claude-sonnet-4-5", {
      inputTokens: 100_000,
      outputTokens: 2_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
    });
    const cached = estimateUsageCostUsd("claude-sonnet-4-5", {
      inputTokens: 100_000,
      outputTokens: 2_000,
      cachedInputTokens: 80_000,
      cacheWriteTokens: 0,
    });
    expect(cached).toBeLessThan(uncached);

    const a = addUsage(EMPTY_USAGE, {
      inputTokens: 1000,
      outputTokens: 200,
      cachedInputTokens: 500,
      cacheWriteTokens: 0,
      calls: 1,
      estimatedCostUsd: 0.01,
    });
    const b = addUsage(a, {
      inputTokens: 2000,
      outputTokens: 300,
      cachedInputTokens: 1000,
      cacheWriteTokens: 0,
      calls: 1,
      estimatedCostUsd: 0.02,
    });
    expect(diffUsage(a, b)).toEqual({
      inputTokens: 2000,
      outputTokens: 300,
      cachedInputTokens: 1000,
      cacheWriteTokens: 0,
      calls: 1,
      estimatedCostUsd: 0.02,
    });
  });
});
