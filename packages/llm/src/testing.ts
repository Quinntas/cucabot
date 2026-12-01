import { Effect, Schema } from "effect";
import { type Llm, LlmError } from "./Llm.ts";

/**
 * Deterministic `Llm` for tests: `respond` receives the object name (or
 * "text") and the prompt, and returns raw JSON / text.
 */
export const scriptedLlm = (respond: (name: string, prompt: string) => unknown): Llm => ({
  provider: "test",
  model: "scripted",
  generateText: (input) => Effect.sync(() => String(respond("text", input.prompt))),
  generateObject: (input) =>
    Schema.decodeUnknownEffect(input.schema)(respond(input.name, input.prompt)).pipe(
      Effect.mapError((error) => new LlmError({ model: "scripted", message: error.message })),
    ),
});
