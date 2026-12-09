import type { ProviderId, ResolvedCredential } from "@cucabot/credentials";
import { Option } from "effect";

export type Endpoint =
  | { readonly api: "openai-compatible"; readonly url: string }
  | { readonly api: "anthropic"; readonly url: string }
  /** OpenAI Responses API with ChatGPT plan tokens (`store: false`, streamed). */
  | { readonly api: "openai-responses"; readonly url: string };

const OPENAI_COMPATIBLE_URLS: Readonly<Partial<Record<ProviderId, string>>> = {
  openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  openrouter: "https://openrouter.ai/api/v1",
  "opencode-go": "https://opencode.ai/inference/go/openai/v1",
  ollama: "http://localhost:11434/v1",
  "github-models": "https://models.github.ai/inference",
};

/** Vertex AI's OpenAI-compatible endpoint; `global` uses the location-less host. */
export const vertexUrl = (project: string, location: string): string => {
  const host =
    location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
  return `https://${host}/v1beta1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}/endpoints/openapi`;
};

/** Pure mapping from a resolved credential to the HTTP API that serves it. */
export const endpointFor = (credential: ResolvedCredential): Endpoint => {
  const override = Option.getOrUndefined(credential.baseUrl);
  switch (credential.provider) {
    case "anthropic":
      return { api: "anthropic", url: override ?? "https://api.anthropic.com" };
    case "vertex":
      return {
        api: "openai-compatible",
        url:
          override ??
          vertexUrl(
            credential.options["project"] ?? "",
            credential.options["location"] ?? "global",
          ),
      };
    case "openai-compatible":
      return { api: "openai-compatible", url: override ?? "" };
    case "chatgpt":
      return { api: "openai-responses", url: override ?? "https://api.openai.com/v1" };
    case "openai":
    case "gemini":
    case "openrouter":
    case "ollama":
    case "opencode-go":
    case "github-models":
      return {
        api: "openai-compatible",
        url: override ?? OPENAI_COMPATIBLE_URLS[credential.provider] ?? "",
      };
  }
};
