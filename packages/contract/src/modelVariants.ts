import { Schema } from "effect";
import type { ProviderId } from "./providers.ts";

/**
 * Per-model request options ("variants"): reasoning effort, fast mode and
 * extended thinking. A credential stores one variant for its review model and
 * one for its fast model. An unset field means the provider's default.
 */
export const ReasoningEffort = Schema.Literals([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type ReasoningEffort = typeof ReasoningEffort.Type;

export const ModelVariant = Schema.Struct({
  effort: Schema.optionalKey(ReasoningEffort),
  fastMode: Schema.optionalKey(Schema.Boolean),
  thinking: Schema.optionalKey(Schema.Boolean),
});
export type ModelVariant = typeof ModelVariant.Type;

export const ModelVariants = Schema.Struct({
  review: Schema.optionalKey(ModelVariant),
  fast: Schema.optionalKey(ModelVariant),
});
export type ModelVariants = typeof ModelVariants.Type;

export interface EffortOption {
  readonly id: ReasoningEffort;
  readonly label: string;
  readonly description: string;
}

/** Which variant controls a model offers. `null` / `false` hides the control. */
export interface ModelCapabilities {
  readonly effort: {
    readonly options: ReadonlyArray<EffortOption>;
    /** The level the provider uses when none is sent. */
    readonly defaultEffort: ReasoningEffort;
  } | null;
  /** Priority processing (OpenAI `service_tier`) or Claude fast output (`speed`). */
  readonly fastMode: boolean;
  /** Extended-thinking toggle, for models that have no effort levels. */
  readonly thinking: boolean;
}

export const NO_CAPABILITIES: ModelCapabilities = {
  effort: null,
  fastMode: false,
  thinking: false,
};

const EFFORT_LABELS: Readonly<Record<ReasoningEffort, string>> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};

const EFFORT_DESCRIPTIONS: Readonly<Record<ReasoningEffort, string>> = {
  none: "No reasoning. Fastest and cheapest.",
  minimal: "Very little reasoning.",
  low: "Light reasoning for simple changes.",
  medium: "Balanced depth and speed.",
  high: "Thorough reasoning for hard changes.",
  xhigh: "Deeper reasoning. Slower.",
  max: "Deepest reasoning. Slowest and most expensive.",
};

export const effortLabel = (effort: ReasoningEffort): string => EFFORT_LABELS[effort];

const efforts = (
  levels: ReadonlyArray<ReasoningEffort>,
  defaultEffort: ReasoningEffort,
): NonNullable<ModelCapabilities["effort"]> => ({
  options: levels.map((id) => ({
    id,
    label: EFFORT_LABELS[id],
    description: EFFORT_DESCRIPTIONS[id],
  })),
  defaultEffort,
});

/** Pure: strips a `vendor/` prefix (OpenRouter, GitHub Models, Vertex AI IDs). */
const bareModel = (model: string): string =>
  model
    .slice(model.lastIndexOf("/") + 1)
    .trim()
    .toLowerCase();

const isClaude = (model: string) => model.startsWith("claude");
/** GPT-5 and later, plus the o-series, accept `reasoning_effort`. */
const isOpenAiReasoning = (model: string) => /^(gpt-([5-9]|\d{2,})|o\d)/.test(model);
const isGemini = (model: string) => /^gemini-([3-9]|\d{2,})/.test(model);
const isGptOss = (model: string) => model.startsWith("gpt-oss");

/** Pure: `claude-opus-4-6` / `claude-opus-4.6` → `{ family: "opus", version: 4.6 }`. */
const claudeVersion = (
  model: string,
): { readonly family: string; readonly version: number } | undefined => {
  const match = /^claude-([a-z]+)-(\d+)(?:[-.](\d)(?!\d))?/.exec(model);
  if (match === null) {
    return undefined;
  }
  return {
    family: match[1] ?? "",
    version: Number(match[2]) + Number(match[3] ?? "0") / 10,
  };
};

/**
 * Claude on the Messages API: effort (`output_config.effort` with adaptive
 * thinking) on 4.6 and later, with `xhigh` from 4.7. Haiku 4.5 only takes an
 * extended-thinking budget. Fast output (`speed: "fast"`, no beta header) is
 * available on Opus 5.5, Fable 5.2 and Mythos 5.2. The Claude API rejects it on
 * Opus 5.6, so a newer model gets the control only once it is listed here.
 */
const claudeCapabilities = (model: string): ModelCapabilities => {
  const parsed = claudeVersion(model);
  if (parsed === undefined) {
    return NO_CAPABILITIES;
  }
  const { family, version } = parsed;
  if (family === "haiku" && version < 5) {
    return { effort: null, fastMode: false, thinking: version >= 4.5 };
  }
  if (version < 4.6) {
    return NO_CAPABILITIES;
  }
  const levels: ReadonlyArray<ReasoningEffort> =
    version >= 4.7 || family === "haiku"
      ? ["low", "medium", "high", "xhigh", "max"]
      : ["low", "medium", "high", "max"];
  const defaultEffort: ReasoningEffort =
    (family === "opus" && version >= 5.5) ||
    (family === "sonnet" && version >= 5.6) ||
    family === "haiku"
      ? "medium"
      : "high";
  const fastMode =
    (family === "opus" && version === 5.5) ||
    ((family === "fable" || family === "mythos") && version === 5.2);
  return { effort: efforts(levels, defaultEffort), fastMode, thinking: false };
};

/** OpenAI GPT-5+ / o-series: `reasoning_effort`, and priority processing as fast mode. */
const openAiCapabilities = (model: string, fastMode: boolean): ModelCapabilities =>
  isOpenAiReasoning(model)
    ? {
        effort: efforts(["none", "low", "medium", "high", "xhigh"], "medium"),
        fastMode,
        thinking: false,
      }
    : NO_CAPABILITIES;

/** Gemini 3+ maps `reasoning_effort` onto its thinking level. */
const geminiCapabilities = (model: string): ModelCapabilities =>
  isGemini(model)
    ? { ...NO_CAPABILITIES, effort: efforts(["low", "medium", "high"], "high") }
    : NO_CAPABILITIES;

/**
 * Pure: the variant controls a provider offers for a model ID. Custom model
 * IDs are matched by family name, so a typed ID gets the same controls as the
 * curated one it names. Gateways with unknown models (OpenAI-compatible,
 * OpenCode Go) offer none.
 */
export const modelCapabilities = (provider: ProviderId, model: string): ModelCapabilities => {
  const bare = bareModel(model);
  if (bare === "") {
    return NO_CAPABILITIES;
  }
  switch (provider) {
    case "anthropic":
      return claudeCapabilities(bare);
    case "openai":
    case "chatgpt":
      return openAiCapabilities(bare, true);
    case "github-models":
      return openAiCapabilities(bare, false);
    case "gemini":
    case "vertex":
      return geminiCapabilities(bare);
    case "openrouter":
      // OpenRouter normalises `reasoning.effort` across vendors.
      return isClaude(bare) || isOpenAiReasoning(bare) || isGemini(bare)
        ? { ...NO_CAPABILITIES, effort: efforts(["low", "medium", "high"], "medium") }
        : NO_CAPABILITIES;
    case "ollama":
      return isGptOss(bare)
        ? { ...NO_CAPABILITIES, effort: efforts(["low", "medium", "high"], "medium") }
        : NO_CAPABILITIES;
    case "openai-compatible":
    case "opencode-go":
      return NO_CAPABILITIES;
  }
};

export const hasModelControls = (capabilities: ModelCapabilities): boolean =>
  capabilities.effort !== null || capabilities.fastMode || capabilities.thinking;

/** Pure: drops options the model does not support, so a stale variant never reaches a request. */
export const supportedVariant = (
  capabilities: ModelCapabilities,
  variant: ModelVariant | undefined,
): ModelVariant => {
  if (variant === undefined) {
    return {};
  }
  const effort =
    variant.effort !== undefined &&
    capabilities.effort?.options.some((option) => option.id === variant.effort) === true
      ? variant.effort
      : undefined;
  return {
    ...(effort === undefined ? {} : { effort }),
    ...(capabilities.fastMode && variant.fastMode === true ? { fastMode: true } : {}),
    ...(capabilities.thinking && variant.thinking === true ? { thinking: true } : {}),
  };
};

/**
 * Pure: short label for a variant, e.g. `High · Fast` (as in T3 Code's traits
 * picker). Shows the default effort when none is set.
 */
export const variantLabel = (
  capabilities: ModelCapabilities,
  variant: ModelVariant | undefined,
): string => {
  const supported = supportedVariant(capabilities, variant);
  const parts: Array<string> = [];
  if (capabilities.effort !== null) {
    parts.push(EFFORT_LABELS[supported.effort ?? capabilities.effort.defaultEffort]);
  }
  if (capabilities.thinking) {
    parts.push(supported.thinking === true ? "Thinking" : "No thinking");
  }
  if (supported.fastMode === true) {
    parts.push("Fast");
  }
  return parts.length === 0 ? "Standard" : parts.join(" · ");
};
