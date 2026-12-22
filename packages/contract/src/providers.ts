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

const m = (
  id: string,
  label: string,
  note: string,
  tier: ModelSuggestion["tier"],
): ModelSuggestion => ({ id, label, note, tier });

/**
 * Curated model IDs per provider for dashboard dropdowns (users can always type
 * a custom ID). Checked against each provider's model catalog in December 2026.
 */
export const PROVIDER_MODELS: Readonly<Record<ProviderId, ReadonlyArray<ModelSuggestion>>> = {
  openai: [
    m("gpt-6.2-astra", "GPT-6.2 Astra", "Flagship reasoning for the hardest reviews", "review"),
    m("gpt-6.2-sol", "GPT-6.2 Sol", "Everyday flagship for coding at scale", "both"),
    m("gpt-6.1-sol", "GPT-6.1 Sol", "Near-Astra depth at lower cost", "review"),
    m("gpt-6.1-terra", "GPT-6.1 Terra", "Fast, efficient reviews & summaries", "fast"),
    m("gpt-6-astra", "GPT-6 Astra", "Previous-gen deep reasoning", "review"),
    m("gpt-6-sol", "GPT-6 Sol", "Previous-gen coding & agents", "both"),
    m("gpt-6-luna", "GPT-6 Luna", "Most efficient, high-volume summaries", "fast"),
    m("gpt-5.6-sol", "GPT-5.6 Sol", "GPT-5.6 flagship", "review"),
    m("gpt-5.6-terra", "GPT-5.6 Terra", "GPT-5.6 balanced", "both"),
    m("gpt-5.6-luna", "GPT-5.6 Luna", "GPT-5.6 low cost", "fast"),
    m("gpt-5.5-pro", "GPT-5.5 Pro", "More compute for precise answers", "review"),
    m("gpt-5.5", "GPT-5.5", "Coding & professional work", "review"),
    m("gpt-5.4-pro", "GPT-5.4 Pro", "GPT-5.4 with more compute", "review"),
    m("gpt-5.4", "GPT-5.4", "Affordable coding model", "both"),
    m("gpt-5.4-mini", "GPT-5.4 mini", "Strongest mini for coding & subagents", "fast"),
    m("gpt-5.2-pro", "GPT-5.2 Pro", "Older pro model", "review"),
    m("gpt-5.2", "GPT-5.2", "Older flagship", "review"),
  ],
  anthropic: [
    m("claude-fable-5-2", "Claude Fable 5.2", "Deepest reasoning for hard PRs", "review"),
    m("claude-opus-5-6", "Claude Opus 5.6", "Agentic coding & security review", "review"),
    m("claude-sonnet-5-6", "Claude Sonnet 5.6", "Best balance of speed & depth", "both"),
    m("claude-haiku-5-5", "Claude Haiku 5.5", "Fastest summaries & notes", "fast"),
    m("claude-mythos-5-2", "Claude Mythos 5.2", "Limited availability", "review"),
    m("claude-opus-5-5", "Claude Opus 5.5", "Previous Opus, has fast mode", "review"),
    m("claude-sonnet-5-5", "Claude Sonnet 5.5", "Previous Sonnet", "both"),
    m("claude-fable-5-1", "Claude Fable 5.1", "Previous Fable", "review"),
    m("claude-fable-5", "Claude Fable 5", "Older Fable", "review"),
    m("claude-opus-5", "Claude Opus 5", "Older Opus", "review"),
    m("claude-sonnet-5", "Claude Sonnet 5", "Older Sonnet", "both"),
    m("claude-opus-4-8", "Claude Opus 4.8", "Claude 4 generation", "review"),
    m("claude-opus-4-7", "Claude Opus 4.7", "Claude 4 generation", "review"),
    m("claude-opus-4-6", "Claude Opus 4.6", "Claude 4 generation", "review"),
    m("claude-sonnet-4-6", "Claude Sonnet 4.6", "Claude 4 generation", "both"),
    m("claude-haiku-4-5-20251001", "Claude Haiku 4.5", "Claude 4 generation, fast", "fast"),
  ],
  gemini: [
    m("gemini-4-carbon", "Gemini 4 Carbon", "Strongest reasoning for complex code", "review"),
    m("gemini-4-neon", "Gemini 4 Neon", "Frontier intelligence, faster", "review"),
    m("gemini-4-hydrogen", "Gemini 4 Hydrogen", "Everyday coding workhorse", "both"),
    m("gemini-3.8-flash", "Gemini 3.8 Flash", "Flash for software engineering", "both"),
    m("gemini-3.6-flash", "Gemini 3.6 Flash", "Previous-gen Flash", "fast"),
    m("gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", "Fastest, cheapest summaries", "fast"),
    m("gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", "Low-cost Flash-Lite", "fast"),
    m("gemini-3.1-pro-preview", "Gemini 3.1 Pro (Preview)", "Gemini 3.1 Pro preview", "review"),
    m("gemini-3-flash-preview", "Gemini 3 Flash (Preview)", "Gemini 3 Flash preview", "fast"),
  ],
  openrouter: [
    m("anthropic/claude-fable-5.2", "Claude Fable 5.2", "Anthropic via OpenRouter", "review"),
    m("anthropic/claude-opus-5.6", "Claude Opus 5.6", "Anthropic via OpenRouter", "review"),
    m("anthropic/claude-sonnet-5.6", "Claude Sonnet 5.6", "Anthropic via OpenRouter", "both"),
    m("anthropic/claude-opus-5.5", "Claude Opus 5.5", "Anthropic via OpenRouter", "review"),
    m("anthropic/claude-sonnet-5.5", "Claude Sonnet 5.5", "Anthropic via OpenRouter", "both"),
    m("anthropic/claude-haiku-5.5", "Claude Haiku 5.5", "Anthropic via OpenRouter", "fast"),
    m("openai/gpt-6.2-astra", "GPT-6.2 Astra", "OpenAI via OpenRouter", "review"),
    m("openai/gpt-6.2-sol-pro", "GPT-6.2 Sol Pro", "OpenAI via OpenRouter", "review"),
    m("openai/gpt-6.2-sol", "GPT-6.2 Sol", "OpenAI via OpenRouter", "both"),
    m("google/gemini-4-carbon", "Gemini 4 Carbon", "Google via OpenRouter", "review"),
    m("google/gemini-4-neon", "Gemini 4 Neon", "Google via OpenRouter", "review"),
    m("google/gemini-4-hydrogen", "Gemini 4 Hydrogen", "Google via OpenRouter", "both"),
    m("google/gemini-3.8-flash", "Gemini 3.8 Flash", "Google via OpenRouter", "fast"),
    m("x-ai/grok-4.7", "Grok 4.7", "xAI via OpenRouter", "review"),
    m("moonshotai/kimi-k3.1-pro", "Kimi K3.1 Pro", "Moonshot AI via OpenRouter", "review"),
    m("moonshotai/kimi-k3", "Kimi K3", "Moonshot AI via OpenRouter", "both"),
    m("deepseek/deepseek-v4-pro-0813", "DeepSeek V4 Pro", "DeepSeek via OpenRouter", "review"),
    m("deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash", "DeepSeek via OpenRouter", "fast"),
    m("qwen/qwen4-max", "Qwen4 Max", "Qwen via OpenRouter", "review"),
    m("qwen/qwen3.8-max", "Qwen3.8 Max", "Qwen via OpenRouter", "both"),
    m("z-ai/glm-5.4", "GLM-5.4", "Z.ai via OpenRouter", "both"),
    m("minimax/minimax-m4", "MiniMax M4", "MiniMax via OpenRouter", "both"),
    m("mistralai/mistral-large-4-0", "Mistral Large 4", "Mistral via OpenRouter", "both"),
  ],
  ollama: [
    m("qwen3.8:27b", "Qwen3.8 27B", "Newest Qwen, strong local coding", "review"),
    m("qwen3.6:35b", "Qwen3.6 35B", "Agentic coding upgrade", "review"),
    m("qwen3-coder:30b", "Qwen3 Coder 30B", "Local MoE coding model", "review"),
    m("gpt-oss:120b", "GPT-OSS 120B", "OpenAI open-weight flagship", "review"),
    m("gpt-oss:20b", "GPT-OSS 20B", "Fast 16GB-VRAM open-weight", "both"),
    m("gemma4:31b", "Gemma 4 31B", "Google open model, good at code", "both"),
    m("gemma4:12b", "Gemma 4 12B", "Smaller Gemma 4", "fast"),
    m("devstral:24b", "Devstral 24B", "Mistral coding agent model", "review"),
    m("devstral-small-2", "Devstral Small 2", "Multi-file edits & summaries", "fast"),
    m("glm-4.7-flash", "GLM-4.7 Flash", "Strong 30B-class model", "both"),
  ],
  "openai-compatible": [m("gpt-6.2-sol", "gpt-6.2-sol", "Enter your gateway's model ID", "both")],
  "github-models": [
    m("openai/gpt-6.2-astra", "OpenAI GPT-6.2 Astra", "Flagship code review", "review"),
    m("openai/gpt-6.2-sol", "OpenAI GPT-6.2 Sol", "Balanced review & speed", "both"),
    m("openai/gpt-5.4-mini", "OpenAI GPT-5.4 mini", "Fast summaries", "fast"),
  ],
  vertex: [
    m("google/gemini-4-carbon", "Gemini 4 Carbon", "Strongest reasoning via Vertex AI", "review"),
    m("google/gemini-4-neon", "Gemini 4 Neon", "Frontier intelligence via Vertex AI", "review"),
    m("google/gemini-4-argon", "Gemini 4 Argon", "GA frontier model via Vertex AI", "both"),
    m("google/gemini-4-hydrogen", "Gemini 4 Hydrogen", "Everyday coding via Vertex AI", "both"),
    m("google/gemini-3.8-flash", "Gemini 3.8 Flash", "GA Flash via Vertex AI", "both"),
    m("google/gemini-3.7-flash", "Gemini 3.7 Flash", "Retires Jan 2027", "fast"),
    m("google/gemini-3.5-flash", "Gemini 3.5 Flash", "GA Flash via Vertex AI", "fast"),
    m("google/gemini-3.5-flash-lite", "Gemini 3.5 Flash-Lite", "Fastest via Vertex AI", "fast"),
    m("google/gemini-3.1-flash-lite", "Gemini 3.1 Flash-Lite", "Low cost via Vertex AI", "fast"),
    m("google/gemini-3.1-pro-preview", "Gemini 3.1 Pro (Preview)", "Pro preview", "review"),
  ],
  "opencode-go": [
    m("kimi-k3", "Kimi K3", "Agentic coding via OpenCode Go", "review"),
    m("kimi-k3.1-pro", "Kimi K3.1 Pro", "Deep review via OpenCode Go", "review"),
    m("grok-4.7", "Grok 4.7", "xAI via OpenCode Go", "review"),
    m("deepseek-v4-pro", "DeepSeek V4 Pro", "Open-weight review via OpenCode Go", "both"),
    m("qwen3.8-max", "Qwen3.8 Max", "Large-context review via OpenCode Go", "review"),
    m("glm-5.3", "GLM-5.3", "Z.ai via OpenCode Go", "both"),
    m("minimax-m3", "MiniMax-M3", "MiniMax via OpenCode Go", "both"),
    m("gemini-4-argon", "Gemini 4 Argon", "Google via OpenCode Go", "both"),
    m("claude-haiku-5-5", "Claude Haiku 5.5", "Anthropic via OpenCode Go", "fast"),
    m("gpt-6-luna", "GPT-6 Luna", "OpenAI via OpenCode Go", "fast"),
    m("gpt-5.6-luna", "GPT-5.6 Luna", "OpenAI via OpenCode Go", "fast"),
    m("qwen3.8-flash", "Qwen3.8 Flash", "Fast summaries via OpenCode Go", "fast"),
    m("glm-5.3-flash", "GLM-5.3 Flash", "Fast summaries via OpenCode Go", "fast"),
  ],
  chatgpt: [
    m("gpt-6.2-sol", "GPT-6.2 Sol", "Balanced review on your ChatGPT plan", "both"),
    m("gpt-6.2-astra", "GPT-6.2 Astra", "Flagship review on your ChatGPT plan", "review"),
    m("gpt-6.1-sol", "GPT-6.1 Sol", "Near-Astra depth on your ChatGPT plan", "review"),
    m("gpt-6.1-terra", "GPT-6.1 Terra", "Fast reviews on your ChatGPT plan", "fast"),
    m("gpt-6-luna", "GPT-6 Luna", "Light summaries on your ChatGPT plan", "fast"),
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
