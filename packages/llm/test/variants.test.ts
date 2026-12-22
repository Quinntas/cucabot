import { describe, expect, test } from "bun:test";
import type { ModelVariant } from "@cucabot/contract";
import type { ResolvedCredential } from "@cucabot/credentials";
import { Effect, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import {
  fromLanguageModel,
  makeLanguageModel,
  resolveVariant,
  THINKING_BUDGET_TOKENS,
  variantRequestFields,
} from "../src/index.ts";

const credential = (provider: ResolvedCredential["provider"]): ResolvedCredential => ({
  id: "c1",
  provider,
  token: Option.some(Redacted.make("key")),
  baseUrl: Option.none(),
  options: {},
  reviewModel: "big",
  fastModel: "small",
  variants: {},
});

describe("resolveVariant", () => {
  test("keeps supported options and drops the rest", () => {
    expect(
      resolveVariant("anthropic", "claude-opus-5-5", { effort: "max", fastMode: true }),
    ).toEqual({ effort: "max", fastMode: true });
    // Sonnet 5.5 has no fast mode; a repo override to it must not send `speed`.
    expect(
      resolveVariant("anthropic", "claude-sonnet-5-5", { effort: "high", fastMode: true }),
    ).toEqual({ effort: "high" });
    expect(resolveVariant("opencode-go", "kimi-k3", { effort: "high" })).toEqual({});
  });
});

describe("variantRequestFields", () => {
  test("anthropic: adaptive thinking with effort, speed, or a thinking budget", () => {
    expect(
      variantRequestFields("anthropic", "anthropic", { effort: "high", fastMode: true }),
    ).toEqual({
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      speed: "fast",
    });
    expect(variantRequestFields("anthropic", "anthropic", { thinking: true })).toEqual({
      thinking: { type: "enabled", budget_tokens: THINKING_BUDGET_TOKENS },
    });
    expect(variantRequestFields("anthropic", "anthropic", {})).toEqual({});
  });

  test("openai-compatible: reasoning_effort and priority tier; OpenRouter reasoning object", () => {
    expect(
      variantRequestFields("openai-compatible", "openai", { effort: "low", fastMode: true }),
    ).toEqual({ reasoning_effort: "low", service_tier: "priority" });
    expect(variantRequestFields("openai-compatible", "openrouter", { effort: "high" })).toEqual({
      reasoning: { effort: "high" },
    });
  });

  test("openai-responses: reasoning object and priority tier", () => {
    expect(
      variantRequestFields("openai-responses", "chatgpt", { effort: "xhigh", fastMode: true }),
    ).toEqual({ reasoning: { effort: "xhigh" }, service_tier: "priority" });
  });
});

const decodeBody = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown));

/** Captures the JSON body of the first request, then fails the call. */
const captureBody = async (
  provider: ResolvedCredential["provider"],
  model: string,
  variant: ModelVariant,
): Promise<Record<string, unknown>> => {
  const bodies: Array<Record<string, unknown>> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const raw =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}";
      bodies.push(decodeBody(JSON.parse(raw)));
      return HttpClientResponse.fromWeb(request, new Response("{}", { status: 500 }));
    }),
  );
  await Effect.runPromise(
    makeLanguageModel(credential(provider), model, variant).pipe(
      Effect.flatMap((languageModel) =>
        languageModel.generateText({ prompt: [{ role: "user", content: "hi" }] }),
      ),
      Effect.provideService(HttpClient.HttpClient, client),
      Effect.flip,
    ),
  );
  const [body] = bodies;
  if (body === undefined) {
    throw new Error("no request sent");
  }
  return body;
};

/** A Messages API response body. */
const reply = (text: string, stopReason: string) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-6",
  content: [{ type: "text", text, citations: null }],
  stop_reason: stopReason,
  stop_sequence: null,
  stop_details: null,
  container: null,
  usage: {
    input_tokens: 10,
    output_tokens: 5,
    cache_creation: null,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    inference_geo: null,
    server_tool_use: null,
    service_tier: "standard",
    output_tokens_details: null,
  },
});

describe("Claude 5.6 structured output", () => {
  test("asks for native JSON and retries a response that broke the schema", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        const raw =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}";
        bodies.push(decodeBody(JSON.parse(raw)));
        const body =
          bodies.length === 1
            ? reply('{"answer":1}', "schema_enforcement_failed")
            : reply('{"answer":2}', "end_turn");
        return HttpClientResponse.fromWeb(request, Response.json(body));
      }),
    );
    const languageModel = await Effect.runPromise(
      makeLanguageModel(credential("anthropic"), "claude-opus-5-6", { effort: "high" }).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      ),
    );
    const llm = fromLanguageModel(languageModel, "anthropic", "claude-opus-5-6");
    const value = await Effect.runPromise(
      llm.generateObject({
        name: "answer",
        system: "s",
        prompt: "p",
        schema: Schema.Struct({ answer: Schema.Number }),
      }),
    );
    expect(value).toEqual({ answer: 2 });
    expect(bodies).toHaveLength(2);
    // The 5.6 models reject a forced tool call and a disabled or budgeted thinking setting.
    expect(bodies[0]).not.toHaveProperty("tool_choice");
    expect(bodies[0]).toMatchObject({
      thinking: { type: "adaptive" },
      output_config: { effort: "high", format: { type: "json_schema" } },
    });
  }, 10_000);
});

describe("makeLanguageModel sends variant fields", () => {
  test("Anthropic Messages request", async () => {
    const body = await captureBody("anthropic", "claude-opus-5-5", {
      effort: "max",
      fastMode: true,
    });
    expect(body).toMatchObject({
      model: "claude-opus-5-5",
      thinking: { type: "adaptive" },
      output_config: { effort: "max" },
      speed: "fast",
    });
  });

  test("Anthropic without a variant sends no thinking, effort or speed", async () => {
    const body = await captureBody("anthropic", "claude-opus-5-5", {});
    expect(body).not.toHaveProperty("thinking");
    expect(body).not.toHaveProperty("speed");
    expect(body).not.toHaveProperty("output_config");
  });

  test("OpenAI chat completions request", async () => {
    const body = await captureBody("openai", "gpt-6.2-sol", { effort: "high", fastMode: true });
    expect(body).toMatchObject({
      model: "gpt-6.2-sol",
      reasoning_effort: "high",
      service_tier: "priority",
    });
  });

  test("OpenRouter chat completions request", async () => {
    const body = await captureBody("openrouter", "anthropic/claude-opus-5.5", { effort: "low" });
    expect(body).toMatchObject({ reasoning: { effort: "low" } });
    expect(body).not.toHaveProperty("reasoning_effort");
  });
});
