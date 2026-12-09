import { Schema } from "effect";

/**
 * Supported model providers. Every route is official: API keys (BYOK), the
 * user's own GitHub (GitHub Models) / Google (Vertex AI) account via OAuth, or
 * a ChatGPT Plus/Pro plan via OpenAI's "Sign in with ChatGPT" plan usage.
 */
export const ProviderId = Schema.Literals([
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "ollama",
  "openai-compatible",
  "opencode-go",
  "github-models",
  "vertex",
  "chatgpt",
]);
export type ProviderId = typeof ProviderId.Type;

export const ApiKeyProviderId = Schema.Literals([
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "ollama",
  "openai-compatible",
  "opencode-go",
]);
export type ApiKeyProviderId = typeof ApiKeyProviderId.Type;

export const AccountProviderId = Schema.Literals(["github-models", "vertex"]);
export type AccountProviderId = typeof AccountProviderId.Type;

export const isAccountProvider = (provider: ProviderId): provider is AccountProviderId =>
  provider === "github-models" || provider === "vertex";

/**
 * Providers connected through their own OAuth flow from the Models page.
 * `chatgpt` stores rotating ChatGPT plan tokens; `openrouter` stores the
 * user-controlled API key that OpenRouter's PKCE flow issues.
 */
export const ConnectProviderId = Schema.Literals(["chatgpt", "openrouter"]);
export type ConnectProviderId = typeof ConnectProviderId.Type;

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
  "opencode-go": "OpenCode Go",
  "github-models": "GitHub Models",
  vertex: "Google Vertex AI",
  chatgpt: "ChatGPT plan",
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
    {
      id: "gpt-6.2-astra",
      label: "GPT-6.2 Astra",
      note: "Flagship frontier reasoning & deep code review",
      tier: "review",
    },
    {
      id: "gpt-6.2-sol",
      label: "GPT-6.2 Sol",
      note: "Balanced high intelligence & speed",
      tier: "both",
    },
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      note: "Fast, cost-efficient summaries & reviews",
      tier: "fast",
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      note: "Lightweight, high-volume summaries",
      tier: "fast",
    },
    {
      id: "gpt-5.4",
      label: "GPT-5.4",
      note: "1M-context coding & agentic review",
      tier: "review",
    },
    {
      id: "gpt-5.4-mini",
      label: "GPT-5.4 mini",
      note: "Fast GPT-5.4 summaries & notes",
      tier: "fast",
    },
    {
      id: "gpt-5.3-codex",
      label: "GPT-5.3 Codex",
      note: "Repository-level coding specialist",
      tier: "review",
    },
  ],
  anthropic: [
    {
      id: "claude-opus-5-5",
      label: "Claude Opus 5.5",
      note: "Flagship agentic coding & security review",
      tier: "review",
    },
    {
      id: "claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      note: "Best balance of speed & review depth",
      tier: "both",
    },
    {
      id: "claude-fable-5-2",
      label: "Claude Fable 5.2",
      note: "Maximum reasoning depth for hard PRs",
      tier: "review",
    },
    {
      id: "claude-haiku-5-5",
      label: "Claude Haiku 5.5",
      note: "Fastest summaries & notes",
      tier: "fast",
    },
    {
      id: "claude-opus-4-6",
      label: "Claude Opus 4.6",
      note: "Previous-gen deep review",
      tier: "review",
    },
    {
      id: "claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
      note: "Previous-gen balanced review",
      tier: "both",
    },
    {
      id: "claude-haiku-4-5",
      label: "Claude Haiku 4.5",
      note: "Previous-gen fast summaries",
      tier: "fast",
    },
  ],
  gemini: [
    {
      id: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      note: "Frontier reasoning & heavy software engineering",
      tier: "review",
    },
    {
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      note: "Frontier intelligence for multi-step agents",
      tier: "review",
    },
    {
      id: "gemini-4-argon",
      label: "Gemini 4 Argon",
      note: "Fast, cost-effective frontier reasoning",
      tier: "both",
    },
    {
      id: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      note: "Everyday coding workhorse & fast reviews",
      tier: "both",
    },
    {
      id: "gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      note: "High-performance Flash for long-horizon code",
      tier: "both",
    },
    {
      id: "gemini-3.6-flash",
      label: "Gemini 3.6 Flash",
      note: "Balanced speed & multimodal review",
      tier: "fast",
    },
    {
      id: "gemini-3.5-flash-lite",
      label: "Gemini 3.5 Flash-Lite",
      note: "Ultra-fast, low-cost summaries",
      tier: "fast",
    },
    {
      id: "gemini-3.1-pro-preview",
      label: "Gemini 3.1 Pro (Preview)",
      note: "Gemini 3.1 flagship reasoning preview",
      tier: "review",
    },
  ],
  openrouter: [
    {
      id: "anthropic/claude-opus-5.5",
      label: "Claude Opus 5.5",
      note: "Anthropic via OpenRouter",
      tier: "review",
    },
    {
      id: "anthropic/claude-sonnet-5.5",
      label: "Claude Sonnet 5.5",
      note: "Anthropic via OpenRouter",
      tier: "both",
    },
    {
      id: "anthropic/claude-fable-5.2",
      label: "Claude Fable 5.2",
      note: "Max reasoning via OpenRouter",
      tier: "review",
    },
    {
      id: "anthropic/claude-haiku-5.5",
      label: "Claude Haiku 5.5",
      note: "Fast Anthropic via OpenRouter",
      tier: "fast",
    },
    {
      id: "openai/gpt-6.2-astra",
      label: "GPT-6.2 Astra",
      note: "OpenAI flagship via OpenRouter",
      tier: "review",
    },
    {
      id: "openai/gpt-6.2-sol",
      label: "GPT-6.2 Sol",
      note: "OpenAI balanced via OpenRouter",
      tier: "both",
    },
    {
      id: "openai/gpt-6-luna",
      label: "GPT-6 Luna",
      note: "Fast OpenAI via OpenRouter",
      tier: "fast",
    },
    {
      id: "google/gemini-4-carbon",
      label: "Gemini 4 Carbon",
      note: "Google frontier via OpenRouter",
      tier: "review",
    },
    {
      id: "google/gemini-4-neon",
      label: "Gemini 4 Neon",
      note: "Google agentic via OpenRouter",
      tier: "review",
    },
    {
      id: "google/gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      note: "Fast Google via OpenRouter",
      tier: "both",
    },
    {
      id: "deepseek/deepseek-v4-flash-latest",
      label: "DeepSeek V4 Flash",
      note: "High-throughput open-weight",
      tier: "fast",
    },
  ],
  ollama: [
    {
      id: "qwen3-coder:30b",
      label: "Qwen3 Coder 30B",
      note: "Top local MoE coding model (256K ctx)",
      tier: "review",
    },
    {
      id: "devstral:24b",
      label: "Devstral 24B",
      note: "Mistral software engineering & tool use",
      tier: "review",
    },
    {
      id: "gpt-oss:120b",
      label: "GPT-OSS 120B",
      note: "OpenAI open-weight flagship reasoning",
      tier: "review",
    },
    {
      id: "gpt-oss:20b",
      label: "GPT-OSS 20B",
      note: "Fast 16GB-VRAM open-weight coding",
      tier: "both",
    },
    {
      id: "devstral-small-2",
      label: "Devstral Small 2",
      note: "Fast local summaries & edits",
      tier: "fast",
    },
  ],
  "openai-compatible": [
    {
      id: "gpt-6.2-sol",
      label: "gpt-6.2-sol",
      note: "Enter your gateway's model ID",
      tier: "both",
    },
  ],
  "github-models": [
    {
      id: "openai/gpt-6.2-astra",
      label: "OpenAI GPT-6.2 Astra",
      note: "Flagship code review",
      tier: "review",
    },
    {
      id: "openai/gpt-6.2-sol",
      label: "OpenAI GPT-6.2 Sol",
      note: "Balanced review & speed",
      tier: "both",
    },
    {
      id: "openai/gpt-5.3-codex",
      label: "OpenAI GPT-5.3 Codex",
      note: "Coding specialist",
      tier: "review",
    },
    {
      id: "openai/gpt-5.4-mini",
      label: "OpenAI GPT-5.4 mini",
      note: "Fast summaries",
      tier: "fast",
    },
  ],
  vertex: [
    {
      id: "google/gemini-4-carbon",
      label: "Gemini 4 Carbon",
      note: "Frontier reasoning via Vertex AI",
      tier: "review",
    },
    {
      id: "google/gemini-4-neon",
      label: "Gemini 4 Neon",
      note: "Frontier agentic workflows via Vertex AI",
      tier: "review",
    },
    {
      id: "google/gemini-4-argon",
      label: "Gemini 4 Argon",
      note: "Fast frontier reasoning via Vertex AI",
      tier: "both",
    },
    {
      id: "google/gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      note: "Everyday coding workhorse via Vertex AI",
      tier: "both",
    },
    {
      id: "google/gemini-3.8-flash",
      label: "Gemini 3.8 Flash",
      note: "High-performance Flash via Vertex AI",
      tier: "both",
    },
    {
      id: "google/gemini-3.5-flash-lite",
      label: "Gemini 3.5 Flash-Lite",
      note: "Ultra-fast summaries via Vertex AI",
      tier: "fast",
    },
    {
      id: "google/gemini-3.1-pro-preview",
      label: "Gemini 3.1 Pro (Preview)",
      note: "Gemini 3.1 flagship preview via Vertex AI",
      tier: "review",
    },
  ],
  "opencode-go": [
    {
      id: "kimi-k3",
      label: "Kimi K3",
      note: "Agentic coding via your OpenCode Go plan",
      tier: "review",
    },
    {
      id: "deepseek-v4-pro",
      label: "DeepSeek V4 Pro",
      note: "Deep open-weight review via OpenCode Go",
      tier: "both",
    },
    {
      id: "qwen3.8-max",
      label: "Qwen3.8 Max",
      note: "Large-context review via OpenCode Go",
      tier: "review",
    },
    {
      id: "qwen3.8-flash",
      label: "Qwen3.8 Flash",
      note: "Fast summaries via OpenCode Go",
      tier: "fast",
    },
  ],
  chatgpt: [
    {
      id: "gpt-6.2-sol",
      label: "GPT-6.2 Sol",
      note: "Balanced review on your ChatGPT plan",
      tier: "both",
    },
    {
      id: "gpt-6.2-astra",
      label: "GPT-6.2 Astra",
      note: "Flagship review (if your plan includes it)",
      tier: "review",
    },
    {
      id: "gpt-6-luna",
      label: "GPT-6 Luna",
      note: "Light summaries on your ChatGPT plan",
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
