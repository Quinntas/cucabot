import {
  type ModelVariant,
  modelCapabilities,
  type ProviderId,
  supportedVariant,
} from "@cucabot/contract";
import type { Endpoint } from "./endpoints.ts";

/** Extended-thinking budget for models that take one (Claude Haiku 4.5). */
export const THINKING_BUDGET_TOKENS = 8192;

/**
 * Pure: the variant a request should use, with options the model does not
 * support removed (a repo override can point a tier at a different model).
 */
export const resolveVariant = (
  provider: ProviderId,
  model: string,
  variant: ModelVariant | undefined,
): ModelVariant => supportedVariant(modelCapabilities(provider, model), variant);

/**
 * Pure: request-body fields for a variant on an API. Unset options add
 * nothing, so the provider default applies.
 *
 * - Anthropic: `output_config.effort` with adaptive thinking, `speed: "fast"`,
 *   or an extended-thinking budget.
 * - OpenAI Responses (ChatGPT plan): `reasoning.effort`, `service_tier: "priority"`.
 * - OpenAI-compatible chat completions: `reasoning_effort` and
 *   `service_tier: "priority"`; OpenRouter takes `reasoning.effort` instead.
 */
export const variantRequestFields = (
  api: Endpoint["api"],
  provider: ProviderId,
  variant: ModelVariant,
): Readonly<Record<string, unknown>> => {
  const fast = variant.fastMode === true;
  switch (api) {
    case "anthropic":
      return {
        ...(variant.effort === undefined
          ? {}
          : { thinking: { type: "adaptive" }, output_config: { effort: variant.effort } }),
        ...(variant.thinking === true
          ? { thinking: { type: "enabled", budget_tokens: THINKING_BUDGET_TOKENS } }
          : {}),
        ...(fast ? { speed: "fast" } : {}),
      };
    case "openai-responses":
      return {
        ...(variant.effort === undefined ? {} : { reasoning: { effort: variant.effort } }),
        ...(fast ? { service_tier: "priority" } : {}),
      };
    case "openai-compatible":
      return {
        ...(variant.effort === undefined
          ? {}
          : provider === "openrouter"
            ? { reasoning: { effort: variant.effort } }
            : { reasoning_effort: variant.effort }),
        ...(fast ? { service_tier: "priority" } : {}),
      };
  }
};
