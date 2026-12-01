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

/** Provider-agnostic model handle used by every agent. */
export interface Llm {
  readonly provider: string;
  readonly model: string;
  readonly generateText: (input: PromptInput) => Effect.Effect<string, LlmError>;
  readonly generateObject: <A>(input: ObjectInput<A>) => Effect.Effect<A, LlmError>;
}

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
          AnthropicLanguageModel.make({ model }).pipe(
            Effect.provideService(AnthropicClient.AnthropicClient, client),
          ),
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

/** Wraps a `LanguageModel` with retries, error mapping and a simple prompt API. */
export const fromLanguageModel = (
  languageModel: LanguageModel.LanguageModel,
  provider: string,
  model: string,
): Llm => {
  const toLlmError = (error: AiError.AiError) => new LlmError({ model, message: error.message });

  const generateText = (input: PromptInput) =>
    languageModel.generateText({ prompt: messages(input) }).pipe(
      Effect.map((response) => response.text),
      Effect.retry(retryPolicy),
      Effect.mapError(toLlmError),
      Effect.withSpan("Llm.generateText", { attributes: { model } }),
    );

  const generateObject = <A>(input: ObjectInput<A>) =>
    languageModel
      .generateObject({ prompt: messages(input), schema: input.schema, objectName: input.name })
      .pipe(
        Effect.map((response) => response.value),
        Effect.retry(retryPolicy),
        Effect.mapError(toLlmError),
        Effect.withSpan("Llm.generateObject", { attributes: { model, object: input.name } }),
      );

  return { provider, model, generateText, generateObject };
};
