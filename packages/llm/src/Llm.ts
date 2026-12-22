import { AnthropicClient, AnthropicLanguageModel } from "@effect/ai-anthropic";
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai-compat";
import type { ModelVariant } from "@cucabot/contract";
import type { ResolvedCredential } from "@cucabot/credentials";
import { Duration, Effect, Option, Schedule, Schema } from "effect";
import type { AiError, LanguageModel } from "effect/ai";
import { HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { endpointFor } from "./endpoints.ts";
import { makeResponsesLanguageModel } from "./responses.ts";
import { variantRequestFields } from "./variants.ts";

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
  /** Multiplier for a whole request whose prompt is longer than `over` input tokens. */
  readonly longPrompt?: { readonly over: number; readonly factor: number };
}

const claudeRates = (
  input: number,
  output: number,
  cacheReadFactor = 0.1,
  longPrompt?: ModelRates["longPrompt"],
): ModelRates => ({
  input,
  output,
  cacheReadFactor,
  cacheWriteFactor: 1.25,
  ...(longPrompt === undefined ? {} : { longPrompt }),
});

/** Claude list prices, checked December 2026. The first matching pattern wins. */
const CLAUDE_RATES: ReadonlyArray<readonly [RegExp, ModelRates]> = [
  [/claude-(fable|mythos)-5[-.]2/i, claudeRates(8, 40, 0.025)],
  [/claude-(fable|mythos)-5[-.]1/i, claudeRates(10, 50, 0.025)],
  [/claude-(fable|mythos)/i, claudeRates(10, 50)],
  [/claude-opus-5[-.][56]/i, claudeRates(4, 20, 0.05)],
  [/claude-opus-(5|4[-.][5-8])/i, claudeRates(5, 25)],
  [/claude.*opus/i, claudeRates(15, 75)],
  [/claude-sonnet-5[-.][56]/i, claudeRates(2, 10, 0.05)],
  [/claude-sonnet-5/i, claudeRates(2, 10)],
  [/claude-haiku-5/i, claudeRates(0.1, 0.5, 0.1, { over: 100_000, factor: 5 })],
  [/claude.*haiku/i, claudeRates(1, 5)],
  [/claude/i, claudeRates(3, 15)],
];

/** Claude bills `speed: "fast"` at twice the standard price. */
const CLAUDE_FAST_FACTOR = 2;

const MODEL_RATES: ReadonlyArray<readonly [RegExp, ModelRates]> = [
  ...CLAUDE_RATES,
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

/** Pure: rough USD cost estimate for the token usage of one request on a model. */
export const estimateUsageCostUsd = (
  model: string,
  tokens: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cachedInputTokens: number;
    readonly cacheWriteTokens: number;
  },
  fastMode = false,
): number => {
  const rates = MODEL_RATES.find(([pattern]) => pattern.test(model))?.[1] ?? DEFAULT_RATES;
  const uncachedInput = Math.max(
    0,
    tokens.inputTokens - tokens.cachedInputTokens - tokens.cacheWriteTokens,
  );
  const factor =
    (rates.longPrompt !== undefined && tokens.inputTokens > rates.longPrompt.over
      ? rates.longPrompt.factor
      : 1) * (fastMode && /claude/i.test(model) ? CLAUDE_FAST_FACTOR : 1);
  const usd =
    (factor *
      (uncachedInput * rates.input +
        tokens.cachedInputTokens * rates.input * rates.cacheReadFactor +
        tokens.cacheWriteTokens * rates.input * rates.cacheWriteFactor +
        tokens.outputTokens * rates.output)) /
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

/**
 * Extra request headers per provider. OpenCode Go only serves coding-agent
 * traffic that names its client and sends a stable session per conversation;
 * one `Llm` handle backs one job, so it gets one session id.
 */
const providerHeaders = (credential: ResolvedCredential): Readonly<Record<string, string>> =>
  credential.provider === "opencode-go"
    ? { "user-agent": "cucabot/1.0", "x-opencode-session": randomUUID() }
    : {};

/**
 * Builds the Effect AI `LanguageModel` for a credential and model name.
 * `variant` (reasoning effort, fast mode, thinking) must already be limited
 * to what the model supports; see `resolveVariant`.
 */
export const makeLanguageModel = (
  credential: ResolvedCredential,
  model: string,
  variant: ModelVariant = {},
): Effect.Effect<LanguageModel.LanguageModel, never, HttpClient.HttpClient> => {
  const endpoint = endpointFor(credential);
  const apiKey = Option.getOrUndefined(credential.token);
  const variantFields = variantRequestFields(endpoint.api, credential.provider, variant);
  switch (endpoint.api) {
    case "anthropic":
      return AnthropicClient.make({ apiKey, apiUrl: endpoint.url }).pipe(
        Effect.flatMap((client) =>
          AnthropicLanguageModel.make({
            model,
            config: { cache_control: { type: "ephemeral" }, ...variantFields },
          }).pipe(Effect.provideService(AnthropicClient.AnthropicClient, client)),
        ),
      );
    case "openai-responses":
      return makeResponsesLanguageModel({
        apiUrl: endpoint.url,
        token: apiKey,
        model,
        extraBody: variantFields,
      });
    case "openai-compatible": {
      const headers = providerHeaders(credential);
      return OpenAiClient.make({
        apiKey,
        apiUrl: endpoint.url,
        ...(Object.keys(headers).length === 0
          ? {}
          : {
              transformClient: HttpClient.mapRequest(HttpClientRequest.setHeaders(headers)),
            }),
      }).pipe(
        Effect.flatMap((client) =>
          OpenAiLanguageModel.make({ model, config: variantFields }).pipe(
            Effect.provideService(OpenAiClient.OpenAiClient, client),
          ),
        ),
      );
    }
  }
};

const retryPolicy = { schedule: Schedule.exponential("1 second"), times: 2 } as const;

/**
 * Time limit for one provider request. Review passes normally answer within a
 * minute or two; a request that hangs past this fails and is retried instead
 * of holding the job until its own time limit.
 */
export const DEFAULT_LLM_CALL_TIMEOUT = Duration.minutes(3);

export interface LlmOptions {
  readonly callTimeout?: Duration.Input;
  /** Requests run in fast mode, which costs more. */
  readonly fastMode?: boolean;
}

class LlmCallTimeout extends Schema.TaggedError<LlmCallTimeout>()("LlmCallTimeout", {
  message: Schema.String,
}) {}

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
  fastMode: boolean,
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
    estimatedCostUsd: estimateUsageCostUsd(
      model,
      {
        inputTokens,
        outputTokens,
        cachedInputTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
      },
      fastMode,
    ),
  };
};

/** Wraps a `LanguageModel` with timeouts, retries, usage tracking, error mapping and a simple prompt API. */
export const fromLanguageModel = (
  languageModel: LanguageModel.LanguageModel,
  provider: string,
  model: string,
  options: LlmOptions = {},
): Llm => {
  const callTimeout = Duration.fromInputUnsafe(options.callTimeout ?? DEFAULT_LLM_CALL_TIMEOUT);
  const toLlmError = (error: AiError.AiError | LlmCallTimeout) =>
    new LlmError({ model, message: error.message });
  let totals: LlmUsage = EMPTY_USAGE;
  const record = (delta: LlmUsage) => {
    totals = addUsage(totals, delta);
  };
  // Usage is recorded per provider response, so every retried call that got a
  // response counts toward the total.
  const call = <A>(
    request: Effect.Effect<A, AiError.AiError>,
    usageOf: (response: A) => Parameters<typeof usageFromResponse>[1],
  ) =>
    request.pipe(
      Effect.tap((response) =>
        Effect.sync(() =>
          record(usageFromResponse(model, usageOf(response), options.fastMode === true)),
        ),
      ),
      Effect.timeoutOrElse({
        duration: callTimeout,
        orElse: () =>
          Effect.fail(
            new LlmCallTimeout({
              message: `LLM call timed out after ${Duration.format(callTimeout)}`,
            }),
          ),
      }),
      Effect.retry(retryPolicy),
      Effect.mapError(toLlmError),
    );

  const generateText = (input: PromptInput) =>
    call(
      languageModel.generateText({ prompt: messages(input) }),
      (response) => response.usage,
    ).pipe(
      Effect.map((response) => response.text),
      Effect.withSpan("Llm.generateText", { attributes: { model } }),
    );

  const generateObject = <A>(input: ObjectInput<A>) =>
    call(
      languageModel.generateObject({
        prompt: messages(input),
        schema: input.schema,
        objectName: input.name,
      }),
      (response) => response.usage,
    ).pipe(
      Effect.map((response) => response.value),
      Effect.withSpan("Llm.generateObject", { attributes: { model, object: input.name } }),
    );

  return { provider, model, generateText, generateObject, usage: () => totals };
};
