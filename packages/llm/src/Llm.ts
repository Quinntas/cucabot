import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";
import type { ResolvedCredential } from "@cucabot/credentials";
import { Effect, Option, Schedule, Schema } from "effect";
import type { AiError, LanguageModel } from "effect/ai";
import type { HttpClient } from "effect/http";
import { endpointFor } from "./endpoints.ts";

export class LlmError extends Schema.TaggedError<LlmError>()("LlmError", {
  model: Schema.String,
  message: Schema.String,
}) {}

export interface PromptInput {
  readonly system: string;
  readonly prompt: string;
}

/** Structured outputs must encode to a JSON object (providers require an object root). */
export type ObjectSchema<A> = Schema.Codec<A, Readonly<Record<string, unknown>>>;

export interface ObjectInput<A> extends PromptInput {
  readonly name: string;
  readonly schema: ObjectSchema<A>;
}

export interface LlmUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens: number;
  readonly calls: number;
  readonly estimatedCostUsd: number;
}

export const EMPTY_USAGE: LlmUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheWriteTokens: 0,
  calls: 0,
  estimatedCostUsd: 0,
};

interface ModelRates {
  /** USD per 1M input tokens. */
  readonly input: number;
  /** USD per 1M output tokens. */
  readonly output: number;
  /** Multiplier for cached input read tokens (typically 0.1x–0.5x). */
  readonly cacheReadFactor: number;
  /** Multiplier for cache write tokens (1.25x on Anthropic, 1x otherwise). */
  readonly cacheWriteFactor: number;
}

const MODEL_RATES: ReadonlyArray<readonly [RegExp, ModelRates]> = [
  [/claude.*opus/i, { input: 15, output: 75, cacheReadFactor: 0.1, cacheWriteFactor: 1.25 }],
  [/claude.*haiku/i, { input: 0.8, output: 4, cacheReadFactor: 0.1, cacheWriteFactor: 1.25 }],
  [/claude/i, { input: 3, output: 15, cacheReadFactor: 0.1, cacheWriteFactor: 1.25 }],
  [
    /gpt-4o-mini|gpt-4\.1-mini|gpt-5-mini|o4-mini|o3-mini/i,
    { input: 0.4, output: 1.6, cacheReadFactor: 0.25, cacheWriteFactor: 1 },
  ],
  [
    /gpt-4\.1|gpt-4o|gpt-5|o3|o1/i,
    { input: 2.5, output: 10, cacheReadFactor: 0.25, cacheWriteFactor: 1 },
  ],
  [/gemini.*flash/i, { input: 0.15, output: 0.6, cacheReadFactor: 0.25, cacheWriteFactor: 1 }],
  [/gemini/i, { input: 1.25, output: 10, cacheReadFactor: 0.25, cacheWriteFactor: 1 }],
];

const DEFAULT_RATES: ModelRates = {
  input: 3,
  output: 15,
  cacheReadFactor: 0.1,
  cacheWriteFactor: 1,
};

/** Pure: rough USD cost estimate for token usage on a model. */
export const estimateUsageCostUsd = (
  model: string,
  tokens: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheWriteTokens: number;
  },
): number => {
  const rates = MODEL_RATES.find(([pattern]) => pattern.test(model))?.[1] ?? DEFAULT_RATES;
  const uncachedInput = Math.max(
    0,
    tokens.inputTokens - tokens.cachedInputTokens - tokens.cacheWriteTokens,
  );
  const usd =
    (uncachedInput * rates.input +
      tokens.cachedInputTokens * rates.input * rates.cacheReadFactor +
      tokens.cacheWriteTokens * rates.input * rates.cacheWriteFactor +
      tokens.outputTokens * rates.output) /
    1_000_000;
  return Math.round(usd * 100_000) / 100_000;
};

/** Pure: merges two usage snapshots. */
export const addUsage = (left: LlmUsage, right: LlmUsage): LlmUsage => ({
  inputTokens: left.inputTokens + right.inputTokens,
  outputTokens: left.outputTokens + right.outputTokens,
  cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
  cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
  calls: left.calls + right.calls,
  estimatedCostUsd:
    Math.round((left.estimatedCostUsd + right.estimatedCostUsd) * 100_000) / 100_000,
});

/** Provider-agnostic model handle used by every agent. */
export interface Llm {
  readonly provider: string;
  readonly model: string;
  readonly generateText: (input: PromptInput) => Effect.Effect<string, LlmError>;
  readonly generateObject: <A>(input: ObjectInput<A>) => Effect.Effect<A, LlmError>;
  /** Cumulative token & cost usage recorded by this handle since creation. */
  readonly usage?: () => LlmUsage;
}

/** Pure: reads cumulative usage from an `Llm` handle (zero when unsupported). */
export const readLlmUsage = (llm: Llm): LlmUsage => llm.usage?.() ?? EMPTY_USAGE;

/** Pure: difference between two usage snapshots from the same `Llm` handle. */
export const diffUsage = (before: LlmUsage, after: LlmUsage): LlmUsage => ({
  inputTokens: Math.max(0, after.inputTokens - before.inputTokens),
  outputTokens: Math.max(0, after.outputTokens - before.outputTokens),
  cachedInputTokens: Math.max(0, after.cachedInputTokens - before.cachedInputTokens),
  cacheWriteTokens: Math.max(0, after.cacheWriteTokens - before.cacheWriteTokens),
  calls: Math.max(0, after.calls - before.calls),
  estimatedCostUsd:
    Math.round(Math.max(0, after.estimatedCostUsd - before.estimatedCostUsd) * 100_000) / 100_000,
});

const messages = (input: PromptInput) =>
  [
    { role: "system", content: input.system },
    { role: "user", content: input.prompt },
  ] as const;

/** Builds the Effect AI `LanguageModel` for a credential and model name. */
export const makeLanguageModel = (
  credential: ResolvedCredential,
  model: string,
): Effect.Effect<LanguageModel.LanguageModel, never, HttpClient.HttpClient> => {
  const endpoint = endpointFor(credential);
  const apiKey = Option.getOrUndefined(credential.token);
  return endpoint.api === "anthropic"
    ? AnthropicClient.make({ apiKey, apiUrl: endpoint.url }).pipe(
        Effect.flatMap((client) =>
          AnthropicLanguageModel.make({
            model,
            config: { cache_control: { type: "ephemeral" } },
          }).pipe(Effect.provideService(AnthropicClient.AnthropicClient, client)),
        ),
      )
    : OpenAiClient.make({ apiKey, apiUrl: endpoint.url }).pipe(
        Effect.flatMap((client) =>
          OpenAiLanguageModel.make({ model }).pipe(
            Effect.provideService(OpenAiClient.OpenAiClient, client),
          ),
        ),
      );
};

const retryPolicy = { schedule: Schedule.exponential("1 second"), times: 2 } as const;

const usageFromResponse = (
  model: string,
  usage: {
    readonly inputTokens?: {
      readonly total?: number | undefined;
      readonly uncached?: number | undefined;
      readonly cacheRead?: number | undefined;
      readonly cacheWrite?: number | undefined;
    };
    readonly outputTokens?: {
      readonly total?: number | undefined;
    };
  },
): LlmUsage => {
  const cacheRead = usage.inputTokens?.cacheRead ?? 0;
  const cacheWrite = usage.inputTokens?.cacheWrite ?? 0;
  const uncached = usage.inputTokens?.uncached ?? 0;
  const inputTokens = usage.inputTokens?.total ?? uncached + cacheRead + cacheWrite;
  const outputTokens = usage.outputTokens?.total ?? 0;
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    calls: 1,
    estimatedCostUsd: estimateUsageCostUsd(model, {
      inputTokens,
      outputTokens,
      cachedInputTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
    }),
  };
};

/** Wraps a `LanguageModel` with retries, usage tracking, error mapping and a simple prompt API. */
export const fromLanguageModel = (
  languageModel: LanguageModel.LanguageModel,
  provider: string,
  model: string,
): Llm => {
  const toLlmError = (error: AiError.AiError) => new LlmError({ model, message: error.message });
  let totals: LlmUsage = EMPTY_USAGE;
  const record = (delta: LlmUsage) => {
    totals = addUsage(totals, delta);
  };

  const generateText = (input: PromptInput) =>
    languageModel.generateText({ prompt: messages(input) }).pipe(
      Effect.tap((response) => Effect.sync(() => record(usageFromResponse(model, response.usage)))),
      Effect.map((response) => response.text),
      Effect.retry(retryPolicy),
      Effect.mapError(toLlmError),
      Effect.withSpan("Llm.generateText", { attributes: { model } }),
    );

  const generateObject = <A>(input: ObjectInput<A>) =>
    languageModel
      .generateObject({ prompt: messages(input), schema: input.schema, objectName: input.name })
      .pipe(
        Effect.tap((response) =>
          Effect.sync(() => record(usageFromResponse(model, response.usage))),
        ),
        Effect.map((response) => response.value),
        Effect.retry(retryPolicy),
        Effect.mapError(toLlmError),
        Effect.withSpan("Llm.generateObject", { attributes: { model, object: input.name } }),
      );

  return { provider, model, generateText, generateObject, usage: () => totals };
};
