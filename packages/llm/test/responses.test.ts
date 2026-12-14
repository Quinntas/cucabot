import { describe, expect, test } from "bun:test";
import type { ResolvedCredential } from "@cucabot/credentials";
import { Effect, Option, Redacted, Schema } from "effect";
import { Prompt } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import {
  endpointFor,
  fromLanguageModel,
  makeResponsesLanguageModel,
  parseResponsesStream,
  readLlmUsage,
  toResponsesInput,
} from "../src/index.ts";

const sse = (events: ReadonlyArray<Record<string, unknown>>) =>
  events
    .map((event) => `event: ${String(event["type"])}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");

const completed = (usage?: Record<string, unknown>) => ({
  type: "response.completed",
  response: { status: "completed", ...(usage === undefined ? {} : { usage }) },
});

const credential = (provider: ResolvedCredential["provider"]): ResolvedCredential => ({
  id: "c1",
  provider,
  token: Option.none(),
  baseUrl: Option.none(),
  options: {},
  reviewModel: "big",
  fastModel: "small",
  variants: {},
});

describe("endpoints", () => {
  test("chatgpt uses the Responses API and opencode-go the Go gateway", () => {
    expect(endpointFor(credential("chatgpt"))).toEqual({
      api: "openai-responses",
      url: "https://api.openai.com/v1",
    });
    expect(endpointFor(credential("opencode-go"))).toEqual({
      api: "openai-compatible",
      url: "https://opencode.ai/inference/go/openai/v1",
    });
  });
});

describe("parseResponsesStream", () => {
  test("joins text deltas and reads usage on response.completed", () => {
    const outcome = parseResponsesStream(
      sse([
        { type: "response.created", response: {} },
        { type: "response.output_text.delta", delta: "Hel" },
        { type: "response.output_text.delta", delta: "lo" },
        completed({
          input_tokens: 100,
          output_tokens: 20,
          input_tokens_details: { cached_tokens: 40 },
          output_tokens_details: { reasoning_tokens: 5 },
        }),
      ]),
    );
    expect(outcome).toEqual({
      _tag: "Completed",
      result: {
        text: "Hello",
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          input_tokens_details: { cached_tokens: 40 },
          output_tokens_details: { reasoning_tokens: 5 },
        },
      },
    });
  });

  test("falls back to the final output when no deltas arrived", () => {
    const outcome = parseResponsesStream(
      sse([
        {
          type: "response.completed",
          response: { output: [{ content: [{ type: "output_text", text: "done" }] }] },
        },
      ]),
    );
    expect(outcome._tag === "Completed" && outcome.result.text).toBe("done");
  });

  test("a stream that fails after starting is a failure", () => {
    const outcome = parseResponsesStream(
      sse([
        { type: "response.output_text.delta", delta: "partial" },
        {
          type: "response.failed",
          response: {
            error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" },
          },
        },
      ]),
    );
    expect(outcome).toEqual({
      _tag: "Failed",
      code: "subscription_sharing_usage_limit_exceeded",
      message: "limit",
    });
    expect(
      parseResponsesStream(sse([{ type: "response.output_text.delta", delta: "x" }]))._tag,
    ).toBe("Failed");
    expect(
      parseResponsesStream(
        sse([{ type: "response.incomplete", response: { incomplete_details: { reason: "max" } } }]),
      ),
    ).toEqual({ _tag: "Failed", code: "incomplete", message: "Response incomplete: max" });
  });
});

describe("toResponsesInput", () => {
  test("moves system messages into instructions", () => {
    const prompt = Prompt.make([
      { role: "system", content: "Be terse." },
      { role: "user", content: "Review this." },
    ]);
    expect(toResponsesInput(prompt)).toEqual({
      instructions: "Be terse.",
      input: [{ role: "user", content: [{ type: "input_text", text: "Review this." }] }],
    });
  });
});

const run = (status: number, body: string, extraBody?: Readonly<Record<string, unknown>>) => {
  const requests: Array<{ url: string; auth: string | undefined; body: unknown }> = [];
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const raw =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
      requests.push({
        url: request.url,
        auth: request.headers["authorization"],
        body: JSON.parse(raw),
      });
      return HttpClientResponse.fromWeb(request, new Response(body, { status }));
    }),
  );
  const llm = makeResponsesLanguageModel({
    apiUrl: "https://api.openai.com/v1",
    token: Redacted.make("plan-token"),
    model: "gpt-6.2-sol",
    ...(extraBody === undefined ? {} : { extraBody }),
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.map((model) => fromLanguageModel(model, "chatgpt", "gpt-6.2-sol")),
  );
  return { requests, llm };
};

describe("makeResponsesLanguageModel", () => {
  test("sends a plan-compatible request and decodes structured output", async () => {
    const { requests, llm } = run(
      200,
      sse([
        { type: "response.output_text.delta", delta: '{"answer":' },
        { type: "response.output_text.delta", delta: "42}" },
        completed({ input_tokens: 10, output_tokens: 3 }),
      ]),
    );
    const handle = await Effect.runPromise(llm);
    const value = await Effect.runPromise(
      handle.generateObject({
        name: "answer",
        system: "You review code.",
        prompt: "What is the answer?",
        schema: Schema.Struct({ answer: Schema.Number }),
      }),
    );
    expect(value.answer).toBe(42);
    expect(readLlmUsage(handle).inputTokens).toBe(10);
    const [sent] = requests;
    expect(sent?.url).toBe("https://api.openai.com/v1/responses");
    expect(sent?.auth).toBe("Bearer plan-token");
    expect(sent?.body).toMatchObject({
      model: "gpt-6.2-sol",
      instructions: "You review code.",
      store: false,
      stream: true,
      input: [{ role: "user", content: [{ type: "input_text", text: "What is the answer?" }] }],
      text: { format: { type: "json_schema", name: "answer", strict: true } },
    });
    expect(sent?.body).not.toHaveProperty("temperature");
    expect(sent?.body).not.toHaveProperty("max_output_tokens");
  });

  test("sends variant fields (reasoning effort, priority tier)", async () => {
    const { requests, llm } = run(
      200,
      sse([{ type: "response.output_text.delta", delta: "ok" }, completed()]),
      { reasoning: { effort: "high" }, service_tier: "priority" },
    );
    const handle = await Effect.runPromise(llm);
    await Effect.runPromise(handle.generateText({ system: "s", prompt: "p" }));
    expect(requests[0]?.body).toMatchObject({
      model: "gpt-6.2-sol",
      reasoning: { effort: "high" },
      service_tier: "priority",
      store: false,
      stream: true,
    });
  });

  test("surfaces plan usage errors", async () => {
    const { llm } = run(
      429,
      JSON.stringify({
        error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" },
      }),
    );
    const handle = await Effect.runPromise(llm);
    const error = await Effect.runPromise(
      Effect.flip(handle.generateText({ system: "", prompt: "hi" })),
    );
    expect(error.message).toContain("ChatGPT plan usage limit reached");
  });
});
