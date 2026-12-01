import { Schema } from "effect";

/**
 * Supported model providers. Every route is official: API keys (BYOK) or the
 * user's own GitHub (GitHub Models) / Google (Vertex AI) account via OAuth.
 */
export const ProviderId = Schema.Literals([
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "ollama",
  "openai-compatible",
  "github-models",
  "vertex",
]);
export type ProviderId = typeof ProviderId.Type;

export const ApiKeyProviderId = Schema.Literals([
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "ollama",
  "openai-compatible",
]);
export type ApiKeyProviderId = typeof ApiKeyProviderId.Type;

export const AccountProviderId = Schema.Literals(["github-models", "vertex"]);
export type AccountProviderId = typeof AccountProviderId.Type;

export const isAccountProvider = (provider: ProviderId): provider is AccountProviderId =>
  provider === "github-models" || provider === "vertex";

/** Better Auth social provider backing an account-based model provider. */
export const oauthProviderFor = (provider: AccountProviderId): "github" | "google" =>
  provider === "github-models" ? "github" : "google";

export const requiresApiKey = (provider: ApiKeyProviderId): boolean => provider !== "ollama";

export const requiresBaseUrl = (provider: ApiKeyProviderId): boolean =>
  provider === "openai-compatible";

export const PROVIDER_LABELS: Readonly<Record<ProviderId, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini (AI Studio)",
  openrouter: "OpenRouter",
  ollama: "Ollama",
  "openai-compatible": "OpenAI-compatible",
  "github-models": "GitHub Models",
  vertex: "Google Vertex AI",
};
