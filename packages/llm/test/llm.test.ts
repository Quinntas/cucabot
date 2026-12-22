import { describe, expect, test } from "bun:test";
import type { ResolvedCredential } from "@cucabot/credentials";
import { Effect, Option, Schema, Stream } from "effect";
import { LanguageModel } from "effect/ai";
import {
  addUsage,
  chooseModel,
  diffUsage,
  EMPTY_USAGE,
  endpointFor,
  estimateUsageCostUsd,
  fromLanguageModel,
  readLlmUsage,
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
  variants: {},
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

    // The current models cost far less than earlier ones, and spend caps use this number.
    const million = {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
    };
    expect(estimateUsageCostUsd("claude-opus-5-6", million)).toBe(24);
    expect(estimateUsageCostUsd("anthropic/claude-opus-5.6", million)).toBe(24);
    expect(estimateUsageCostUsd("claude-sonnet-5-6", million)).toBe(12);
    expect(estimateUsageCostUsd("claude-opus-4-8", million)).toBe(30);
    expect(estimateUsageCostUsd("claude-sonnet-4-6", million)).toBe(18);
    expect(estimateUsageCostUsd("claude-fable-5-2", million)).toBe(48);
    expect(
      estimateUsageCostUsd("claude-opus-5-6", {
        ...million,
        outputTokens: 0,
        cachedInputTokens: 1_000_000,
      }),
    ).toBe(0.2);
    // Fast mode doubles the price; long Haiku 5.5 prompts cost five times as much.
    expect(estimateUsageCostUsd("claude-opus-5-5", million, true)).toBe(48);
    expect(estimateUsageCostUsd("claude-haiku-5-5", { ...million, inputTokens: 100_000 })).toBe(
      0.51,
    );
    expect(estimateUsageCostUsd("claude-haiku-5-5", million)).toBe(3);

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

const finish = (inputTokens: number, outputTokens: number) => ({
  type: "finish" as const,
  reason: "stop" as const,
  usage: {
    inputTokens: { total: inputTokens, cacheRead: 10, uncached: inputTokens - 10 },
    outputTokens: { total: outputTokens },
  },
});

describe("fromLanguageModel", () => {
  test("adds up usage across every call and fails a hung call over to a retry", async () => {
    let requests = 0;
    const languageModel = await Effect.runPromise(
      LanguageModel.make({
        generateText: () =>
          Effect.suspend(() => {
            requests += 1;
            // The second request hangs; the timeout must cut it and retry.
            return requests === 2
              ? Effect.never
              : Effect.succeed([
                  { type: "text" as const, text: `{"answer":"reply ${requests}"}` },
                  finish(1000 * requests, 50),
                ]);
          }),
        streamText: () => Stream.empty,
      }),
    );
    const llm = fromLanguageModel(languageModel, "test", "claude-sonnet", {
      callTimeout: "50 millis",
    });
    const first = await Effect.runPromise(llm.generateText({ system: "s", prompt: "one" }));
    const second = await Effect.runPromise(
      llm.generateObject({
        name: "answer",
        schema: Schema.Struct({ answer: Schema.String }),
        system: "s",
        prompt: "two",
      }),
    );

    expect(first).toBe(`{"answer":"reply 1"}`);
    expect(second).toEqual({ answer: "reply 3" });
    expect(requests).toBe(3);
    expect(readLlmUsage(llm)).toEqual({
      inputTokens: 4000,
      outputTokens: 100,
      cachedInputTokens: 20,
      cacheWriteTokens: 0,
      calls: 2,
      estimatedCostUsd: 0.01344,
    });
  }, 10_000);

  test("fails with an LlmError once every attempt times out", async () => {
    const languageModel = await Effect.runPromise(
      LanguageModel.make({ generateText: () => Effect.never, streamText: () => Stream.empty }),
    );
    const llm = fromLanguageModel(languageModel, "test", "claude-sonnet", {
      callTimeout: "20 millis",
    });
    const error = await Effect.runPromise(
      Effect.flip(llm.generateText({ system: "s", prompt: "hang" })),
    );
    expect(error._tag).toBe("LlmError");
    expect(error.message).toContain("timed out");
    expect(readLlmUsage(llm).calls).toBe(0);
  }, 10_000);
});
