import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import {
  hasModelControls,
  modelCapabilities,
  ModelVariants,
  PROVIDER_MODELS,
  supportedVariant,
  variantLabel,
} from "../src/index.ts";

const effortIds = (provider: Parameters<typeof modelCapabilities>[0], model: string) =>
  modelCapabilities(provider, model).effort?.options.map((option) => option.id) ?? [];

describe("modelCapabilities", () => {
  test("Claude effort levels, defaults and fast mode follow the model generation", () => {
    const opus55 = modelCapabilities("anthropic", "claude-opus-5-5");
    expect(opus55.effort?.defaultEffort).toBe("medium");
    expect(effortIds("anthropic", "claude-opus-5-5")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(opus55.fastMode).toBe(true);
    expect(modelCapabilities("anthropic", "claude-fable-5-2").fastMode).toBe(true);
    expect(modelCapabilities("anthropic", "claude-fable-5-1").fastMode).toBe(false);
    expect(modelCapabilities("anthropic", "claude-opus-4-8").fastMode).toBe(false);

    const sonnet = modelCapabilities("anthropic", "claude-sonnet-5-5");
    expect(sonnet.effort?.defaultEffort).toBe("high");
    expect(sonnet.fastMode).toBe(false);

    const opus56 = modelCapabilities("anthropic", "claude-opus-5-6");
    expect(opus56.effort).toEqual(opus55.effort);
    expect(opus56.fastMode).toBe(false);
    const sonnet56 = modelCapabilities("anthropic", "claude-sonnet-5-6");
    expect(sonnet56.effort?.defaultEffort).toBe("medium");
    expect(sonnet56.fastMode).toBe(false);

    expect(effortIds("anthropic", "claude-sonnet-4-6")).toEqual(["low", "medium", "high", "max"]);
    expect(modelCapabilities("anthropic", "claude-haiku-5-5").effort?.defaultEffort).toBe("medium");
  });

  test("Claude Haiku 4.5 gets a thinking toggle, older Claude nothing", () => {
    expect(modelCapabilities("anthropic", "claude-haiku-4-5-20251001")).toEqual({
      effort: null,
      fastMode: false,
      thinking: true,
    });
    expect(hasModelControls(modelCapabilities("anthropic", "claude-sonnet-4-5"))).toBe(false);
  });

  test("OpenAI reasoning models get effort and fast mode; GitHub Models only effort", () => {
    const openai = modelCapabilities("openai", "gpt-6.2-sol");
    expect(openai.effort?.defaultEffort).toBe("medium");
    expect(openai.fastMode).toBe(true);
    expect(modelCapabilities("chatgpt", "gpt-6.2-astra").fastMode).toBe(true);
    const github = modelCapabilities("github-models", "openai/gpt-6.2-sol");
    expect(github.effort).not.toBeNull();
    expect(github.fastMode).toBe(false);
    expect(hasModelControls(modelCapabilities("openai", "gpt-4o"))).toBe(false);
  });

  test("vendor prefixes, case and gateways", () => {
    expect(effortIds("vertex", "google/Gemini-4-Carbon")).toEqual(["low", "medium", "high"]);
    expect(effortIds("openrouter", "anthropic/claude-opus-5.5")).toEqual(["low", "medium", "high"]);
    expect(hasModelControls(modelCapabilities("openrouter", "x-ai/grok-4.7"))).toBe(false);
    expect(hasModelControls(modelCapabilities("ollama", "gpt-oss:20b"))).toBe(true);
    expect(hasModelControls(modelCapabilities("ollama", "qwen3.8:27b"))).toBe(false);
    expect(hasModelControls(modelCapabilities("opencode-go", "kimi-k3"))).toBe(false);
    expect(hasModelControls(modelCapabilities("openai-compatible", "gpt-6.2-sol"))).toBe(false);
    expect(hasModelControls(modelCapabilities("anthropic", ""))).toBe(false);
  });

  test("every curated Anthropic, OpenAI and ChatGPT model has controls", () => {
    for (const provider of ["anthropic", "openai", "chatgpt"] as const) {
      for (const model of PROVIDER_MODELS[provider]) {
        expect([model.id, hasModelControls(modelCapabilities(provider, model.id))]).toEqual([
          model.id,
          true,
        ]);
      }
    }
  });
});

describe("supportedVariant & variantLabel", () => {
  test("drops options the model does not support", () => {
    const sonnet = modelCapabilities("anthropic", "claude-sonnet-4-6");
    expect(supportedVariant(sonnet, { effort: "xhigh", fastMode: true, thinking: true })).toEqual(
      {},
    );
    const opus = modelCapabilities("anthropic", "claude-opus-5-5");
    expect(supportedVariant(opus, { effort: "max", fastMode: true })).toEqual({
      effort: "max",
      fastMode: true,
    });
    expect(supportedVariant(opus, undefined)).toEqual({});
  });

  test("labels show the effective effort, thinking and fast mode", () => {
    const opus = modelCapabilities("anthropic", "claude-opus-5-5");
    expect(variantLabel(opus, undefined)).toBe("Medium");
    expect(variantLabel(opus, { effort: "high", fastMode: true })).toBe("High · Fast");
    expect(variantLabel(opus, { effort: "xhigh" })).toBe("Extra High");
    const haiku = modelCapabilities("anthropic", "claude-haiku-4-5");
    expect(variantLabel(haiku, {})).toBe("No thinking");
    expect(variantLabel(haiku, { thinking: true })).toBe("Thinking");
    expect(variantLabel(modelCapabilities("openai", "gpt-4o"), { effort: "high" })).toBe(
      "Standard",
    );
  });

  test("ModelVariants rejects unknown effort levels", () => {
    const decode = Schema.decodeUnknownOption(ModelVariants);
    expect(decode({ review: { effort: "high", fastMode: true } })._tag).toBe("Some");
    expect(decode({ review: { effort: "turbo" } })._tag).toBe("None");
  });
});
