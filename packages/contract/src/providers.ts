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

export interface ModelSuggestion {
  readonly id: string;
  readonly label: string;
  readonly note: string;
  readonly tier: "review" | "fast" | "both";
}

/** Curated model IDs per provider for dashboard dropdowns (users can always type a custom ID). */
export const PROVIDER_MODELS: Readonly<Record<ProviderId, ReadonlyArray<ModelSuggestion>>> = {
  openai: [
    { id: "gpt-5", label: "GPT-5", note: "Flagship reasoning & code review", tier: "review" },
    { id: "gpt-5-mini", label: "GPT-5 mini", note: "Fast, low cost", tier: "both" },
    { id: "o3", label: "o3", note: "Deep multi-step reasoning", tier: "review" },
    { id: "gpt-4.1", label: "GPT-4.1", note: "Strong coding & long context", tier: "review" },
    { id: "gpt-4.1-mini", label: "GPT-4.1 mini", note: "Fast summaries & notes", tier: "fast" },
  ],
  anthropic: [
    {
      id: "claude-sonnet-4-5",
      label: "Claude Sonnet 4.5",
      note: "Best balance for code review",
      tier: "review",
    },
    {
      id: "claude-opus-4-1",
      label: "Claude Opus 4.1",
      note: "Highest depth & security review",
      tier: "review",
    },
    {
      id: "claude-haiku-4-5",
      label: "Claude Haiku 4.5",
      note: "Fast summaries & notes",
      tier: "fast",
    },
  ],
  gemini: [
    {
      id: "gemini-2.5-pro",
      label: "Gemini 2.5 Pro",
      note: "Best quality for complex reviews",
      tier: "review",
    },
    {
      id: "gemini-2.5-flash",
      label: "Gemini 2.5 Flash",
      note: "Fast & free-tier friendly",
      tier: "both",
    },
    {
      id: "gemini-2.5-flash-lite",
      label: "Gemini 2.5 Flash-Lite",
      note: "Ultra-fast summaries",
      tier: "fast",
    },
  ],
  openrouter: [
    {
      id: "anthropic/claude-sonnet-4.5",
      label: "Claude Sonnet 4.5",
      note: "Anthropic via OpenRouter",
      tier: "review",
    },
    {
      id: "openai/gpt-5",
      label: "GPT-5",
      note: "OpenAI via OpenRouter",
      tier: "review",
    },
    {
      id: "google/gemini-2.5-pro",
      label: "Gemini 2.5 Pro",
      note: "Google via OpenRouter",
      tier: "review",
    },
    {
      id: "google/gemini-2.5-flash",
      label: "Gemini 2.5 Flash",
      note: "Fast & inexpensive",
      tier: "both",
    },
    {
      id: "deepseek/deepseek-r1",
      label: "DeepSeek R1",
      note: "Open-weight reasoning",
      tier: "review",
    },
  ],
  ollama: [
    {
      id: "qwen2.5-coder:32b",
      label: "Qwen 2.5 Coder 32B",
      note: "Strong local coding",
      tier: "review",
    },
    {
      id: "qwen2.5-coder:14b",
      label: "Qwen 2.5 Coder 14B",
      note: "Balanced local model",
      tier: "both",
    },
    { id: "deepseek-r1:14b", label: "DeepSeek R1 14B", note: "Local reasoning", tier: "review" },
    { id: "llama3.2:latest", label: "Llama 3.2", note: "Fast local summaries", tier: "fast" },
  ],
  "openai-compatible": [
    { id: "gpt-4.1", label: "gpt-4.1", note: "Enter your gateway's model ID", tier: "both" },
  ],
  "github-models": [
    { id: "openai/gpt-4.1", label: "OpenAI GPT-4.1", note: "Strong code review", tier: "review" },
    {
      id: "openai/gpt-4.1-mini",
      label: "OpenAI GPT-4.1 mini",
      note: "Fast summaries",
      tier: "both",
    },
    { id: "openai/o3-mini", label: "OpenAI o3-mini", note: "Reasoning", tier: "review" },
    {
      id: "meta/Llama-3.3-70B-Instruct",
      label: "Llama 3.3 70B",
      note: "Open-weight via GitHub",
      tier: "both",
    },
  ],
  vertex: [
    {
      id: "google/gemini-2.5-pro",
      label: "Gemini 2.5 Pro",
      note: "Vertex OpenAI-compatible ID",
      tier: "review",
    },
    {
      id: "google/gemini-2.5-flash",
      label: "Gemini 2.5 Flash",
      note: "Fast Vertex model",
      tier: "both",
    },
    {
      id: "google/gemini-2.5-flash-lite",
      label: "Gemini 2.5 Flash-Lite",
      note: "Ultra-fast summaries",
      tier: "fast",
    },
  ],
};

export const VERTEX_LOCATIONS: ReadonlyArray<{ readonly value: string; readonly label: string }> = [
  { value: "global", label: "global (recommended)" },
  { value: "us-central1", label: "us-central1 (Iowa)" },
  { value: "us-east4", label: "us-east4 (Northern Virginia)" },
  { value: "europe-west1", label: "europe-west1 (Belgium)" },
  { value: "europe-west4", label: "europe-west4 (Netherlands)" },
  { value: "asia-northeast1", label: "asia-northeast1 (Tokyo)" },
  { value: "southamerica-east1", label: "southamerica-east1 (São Paulo)" },
];
