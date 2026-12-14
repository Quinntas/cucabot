import { Effect, Redacted, Stream } from "effect";
import {
  AiError,
  LanguageModel,
  OpenAiStructuredOutput,
  type Prompt,
  type Response,
  Tool,
} from "effect/ai";
import { HttpClient, HttpClientRequest } from "effect/http";

/**
 * Minimal OpenAI Responses API adapter for ChatGPT plan tokens ("Sign in with
 * ChatGPT" plan usage). Plan-funded requests must set `store: false` and
 * `stream: true`, put the system prompt in `instructions`, and omit sampling
 * fields such as `temperature` and `max_output_tokens`
 * (https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).
 * The stream is read to completion and folded into one response.
 */

const MODULE = "ChatGptResponses";

type InputItem =
  | {
      readonly role: "user";
      readonly content: ReadonlyArray<{ readonly type: "input_text"; readonly text: string }>;
    }
  | {
      readonly role: "assistant";
      readonly content: ReadonlyArray<{ readonly type: "output_text"; readonly text: string }>;
    };

/** Pure: splits a prompt into Responses `instructions` and `input` items. */
export const toResponsesInput = (
  prompt: Prompt.Prompt,
): { readonly instructions: string; readonly input: ReadonlyArray<InputItem> } => {
  const instructions: Array<string> = [];
  const input: Array<InputItem> = [];
  for (const message of prompt.content) {
    switch (message.role) {
      case "system":
        instructions.push(message.content);
        break;
      case "user": {
        const content = message.content.flatMap((part) =>
          part.type === "text" ? [{ type: "input_text" as const, text: part.text }] : [],
        );
        if (content.length > 0) {
          input.push({ role: "user", content });
        }
        break;
      }
      case "assistant": {
        const content = message.content.flatMap((part) =>
          part.type === "text" ? [{ type: "output_text" as const, text: part.text }] : [],
        );
        if (content.length > 0) {
          input.push({ role: "assistant", content });
        }
        break;
      }
      case "tool":
        break;
    }
  }
  return { instructions: instructions.join("\n\n"), input };
};

interface ResponsesUsage {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly input_tokens_details?: { readonly cached_tokens?: number };
  readonly output_tokens_details?: { readonly reasoning_tokens?: number };
}

export interface ResponsesResult {
  readonly text: string;
  readonly usage: ResponsesUsage | undefined;
}

export type ResponsesOutcome =
  | { readonly _tag: "Completed"; readonly result: ResponsesResult }
  | { readonly _tag: "Failed"; readonly code: string | undefined; readonly message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const outputText = (response: Record<string, unknown>): string => {
  const output = Array.isArray(response["output"]) ? response["output"] : [];
  return output
    .flatMap((item: unknown) =>
      isRecord(item) && Array.isArray(item["content"]) ? (item["content"] as Array<unknown>) : [],
    )
    .flatMap((part) =>
      isRecord(part) && part["type"] === "output_text" && typeof part["text"] === "string"
        ? [part["text"]]
        : [],
    )
    .join("");
};

const numberAt = (value: unknown, key: string): number | undefined =>
  isRecord(value) && typeof value[key] === "number" ? value[key] : undefined;

/** Pure: reads Responses API token usage. */
const readUsage = (value: unknown): ResponsesUsage | undefined => {
  if (!isRecord(value)) {
    return undefined;
  }
  const input = numberAt(value, "input_tokens");
  const output = numberAt(value, "output_tokens");
  const cached = numberAt(value["input_tokens_details"], "cached_tokens");
  const reasoning = numberAt(value["output_tokens_details"], "reasoning_tokens");
  return {
    ...(input === undefined ? {} : { input_tokens: input }),
    ...(output === undefined ? {} : { output_tokens: output }),
    ...(cached === undefined ? {} : { input_tokens_details: { cached_tokens: cached } }),
    ...(reasoning === undefined ? {} : { output_tokens_details: { reasoning_tokens: reasoning } }),
  };
};

const errorFrom = (value: unknown): { code: string | undefined; message: string } => {
  const error = isRecord(value) ? value : {};
  const code = typeof error["code"] === "string" ? error["code"] : undefined;
  const message = typeof error["message"] === "string" ? error["message"] : (code ?? "unknown");
  return { code, message };
};

/**
 * Pure: folds a Responses server-sent event stream into the final text and
 * usage. Only `response.completed` counts as success; a stream can start and
 * then end with `response.failed` (e.g. a plan usage limit).
 */
export const parseResponsesStream = (body: string): ResponsesOutcome => {
  let text = "";
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data === "" || data === "[DONE]") {
      continue;
    }
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      continue;
    }
    if (!isRecord(event)) {
      continue;
    }
    const response = isRecord(event["response"]) ? event["response"] : {};
    switch (event["type"]) {
      case "response.output_text.delta":
        text += typeof event["delta"] === "string" ? event["delta"] : "";
        break;
      case "response.completed":
        return {
          _tag: "Completed",
          result: {
            text: text === "" ? outputText(response) : text,
            usage: readUsage(response["usage"]),
          },
        };
      case "response.failed":
        return { _tag: "Failed", ...errorFrom(response["error"]) };
      case "response.incomplete": {
        const details = isRecord(response["incomplete_details"])
          ? response["incomplete_details"]
          : {};
        const reason = typeof details["reason"] === "string" ? details["reason"] : "unknown";
        return { _tag: "Failed", code: "incomplete", message: `Response incomplete: ${reason}` };
      }
      case "error":
        return { _tag: "Failed", ...errorFrom(isRecord(event["error"]) ? event["error"] : event) };
    }
  }
  return { _tag: "Failed", code: undefined, message: "Stream ended before response.completed" };
};

const usageParts = (usage: ResponsesUsage | undefined): typeof Response.Usage.Encoded => {
  const input = usage?.input_tokens;
  const cached = usage?.input_tokens_details?.cached_tokens ?? 0;
  const output = usage?.output_tokens;
  const reasoning = usage?.output_tokens_details?.reasoning_tokens ?? 0;
  return {
    inputTokens: {
      uncached: input === undefined ? undefined : input - cached,
      total: input,
      cacheRead: input === undefined ? undefined : cached,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: output,
      text: output === undefined ? undefined : output - reasoning,
      reasoning: output === undefined ? undefined : reasoning,
    },
  };
};

const fail = (method: string, description: string) =>
  AiError.make({ module: MODULE, method, reason: new AiError.UnknownError({ description }) });

/** Friendlier wording for plan-usage error codes. */
const describeFailure = (code: string | undefined, message: string): string => {
  switch (code) {
    case "subscription_sharing_usage_limit_exceeded":
      return "ChatGPT plan usage limit reached (check the app's limit in ChatGPT Settings → Usage)";
    case "subscription_sharing_user_not_eligible":
      return "This ChatGPT account is not eligible for plan usage (Plus or Pro required)";
    case "subscription_sharing_invalid_user":
      return "ChatGPT rejected the connection. Reconnect ChatGPT on the Models page.";
    case undefined:
      return message;
    default:
      return `${code}: ${message}`;
  }
};

export interface ResponsesModelOptions {
  readonly apiUrl: string;
  readonly token: Redacted.Redacted | undefined;
  readonly model: string;
  /** Extra request fields (`reasoning`, `service_tier`) from the model variant. */
  readonly extraBody?: Readonly<Record<string, unknown>>;
}

/** Builds an Effect AI `LanguageModel` backed by the Responses API. */
export const makeResponsesLanguageModel = (
  options: ResponsesModelOptions,
): Effect.Effect<LanguageModel.LanguageModel, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;

    const request = (providerOptions: LanguageModel.ProviderOptions) =>
      Effect.gen(function* () {
        const method = "generateText";
        const { instructions, input } = toResponsesInput(providerOptions.prompt);
        const responseFormat = providerOptions.responseFormat;
        const format =
          responseFormat.type === "json"
            ? {
                type: "json_schema",
                name: responseFormat.objectName,
                schema: yield* Effect.try({
                  try: () =>
                    Tool.getJsonSchemaFromSchema(responseFormat.schema, {
                      transformer: OpenAiStructuredOutput.toCodecOpenAI,
                    }),
                  catch: (error) =>
                    AiError.make({
                      module: MODULE,
                      method,
                      reason: new AiError.UnsupportedSchemaError({
                        description: error instanceof Error ? error.message : String(error),
                      }),
                    }),
                }),
                strict: true,
              }
            : { type: "text" };
        const body = {
          ...options.extraBody,
          model: options.model,
          ...(instructions === "" ? {} : { instructions }),
          input,
          store: false,
          stream: true,
          text: { format },
        };
        const response = yield* HttpClientRequest.post(`${options.apiUrl}/responses`).pipe(
          options.token === undefined
            ? (req) => req
            : HttpClientRequest.bearerToken(Redacted.value(options.token)),
          HttpClientRequest.setHeader("accept", "text/event-stream"),
          HttpClientRequest.bodyJsonUnsafe(body),
          client.execute,
          Effect.mapError((error) =>
            fail(method, `Request to the Responses API failed: ${error.message}`),
          ),
        );
        const text = yield* response.text.pipe(
          Effect.mapError((error) => fail(method, `Could not read the response: ${error.message}`)),
        );
        if (response.status < 200 || response.status >= 300) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = undefined;
          }
          const error = isRecord(parsed) && isRecord(parsed["error"]) ? parsed["error"] : undefined;
          const detail =
            error === undefined
              ? isRecord(parsed) && typeof parsed["detail"] === "string"
                ? parsed["detail"]
                : text.slice(0, 300)
              : undefined;
          const { code, message } =
            error === undefined ? { code: undefined, message: detail ?? "" } : errorFrom(error);
          return yield* fail(method, `HTTP ${response.status}: ${describeFailure(code, message)}`);
        }
        const outcome = parseResponsesStream(text);
        if (outcome._tag === "Failed") {
          return yield* fail(method, describeFailure(outcome.code, outcome.message));
        }
        return outcome.result;
      });

    const generateText = (providerOptions: LanguageModel.ProviderOptions) =>
      request(providerOptions).pipe(
        Effect.map((result): Array<Response.PartEncoded> => [
          { type: "text", text: result.text },
          { type: "finish", reason: "stop", usage: usageParts(result.usage) },
        ]),
      );

    const streamText = (providerOptions: LanguageModel.ProviderOptions) =>
      Stream.unwrap(
        request(providerOptions).pipe(
          Effect.map((result) =>
            Stream.fromIterable<Response.StreamPartEncoded>([
              { type: "text-start", id: "0" },
              { type: "text-delta", id: "0", delta: result.text },
              { type: "text-end", id: "0" },
              { type: "finish", reason: "stop", usage: usageParts(result.usage) },
            ]),
          ),
        ),
      );

    return yield* LanguageModel.make({
      generateText,
      streamText,
      codecTransformer: OpenAiStructuredOutput.toCodecOpenAI,
    });
  });
