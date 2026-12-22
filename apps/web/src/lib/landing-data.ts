import {
  BRAND,
  cliInstallCommand,
  type PlanLimits,
  type PlanTier,
  type ProviderId,
} from "@cucabot/contract";

export interface LandingPlan {
  readonly tier: PlanTier;
  readonly name: string;
  readonly tagline: string;
  readonly monthlyPriceUsd: number | null;
  readonly yearlyPriceUsd: number | null;
  readonly contactSales: boolean;
  readonly popular?: boolean;
  readonly limits: PlanLimits;
  readonly highlights: ReadonlyArray<string>;
}

/**
 * Mirrors PLAN_DEFINITIONS in packages/billing/src/catalog.ts for public SSR rendering
 * without pulling server-only dependencies into the web bundle.
 */
export const LANDING_PLANS: ReadonlyArray<LandingPlan> = [
  {
    tier: "free",
    name: "Free",
    tagline: "Core AI code reviews, code graph, memory, and local CLI for small projects.",
    monthlyPriceUsd: 0,
    yearlyPriceUsd: 0,
    contactSales: false,
    limits: {
      maxEnabledRepos: 2,
      maxMembers: 2,
      reviewsPerMonth: 30,
      agentRunsPerMonth: 20,
      insightsHistoryDays: 7,
      maxCustomGuidelines: 5,
      maxChangedLinesPerReview: 20_000,
      hostedModelRunsPerMonth: 0,
    },
    highlights: [
      "PR reviews with finding verification & sticky summaries",
      "Tree-sitter code graph & deterministic secret scan",
      "Repo review memory & REVIEW.md guidelines",
      "Private repos, local Bun CLI & PR thread Q&A",
    ],
  },
  {
    tier: "plus",
    name: "Plus",
    tagline: "Interactive PR agents, headless CI tokens, Slack digests, and higher limits.",
    monthlyPriceUsd: 49,
    yearlyPriceUsd: 490,
    contactSales: false,
    limits: {
      maxEnabledRepos: 10,
      maxMembers: 10,
      reviewsPerMonth: 250,
      agentRunsPerMonth: 150,
      insightsHistoryDays: 30,
      maxCustomGuidelines: 25,
      maxChangedLinesPerReview: 50_000,
      hostedModelRunsPerMonth: 100,
    },
    highlights: [
      "Everything in Free, plus higher quotas per billing period",
      "Review Fixer (`@cucabot fix this`) & Release Notes",
      "Automatic review thread follow-up replies",
      "Headless CI tokens, Slack digest & hosted model (no API key needed)",
    ],
  },
  {
    tier: "pro",
    name: "Pro",
    tagline:
      "Full automation suite with CI fixer, compliance scans, shared rules, and integrations.",
    monthlyPriceUsd: 199,
    yearlyPriceUsd: 1990,
    contactSales: false,
    popular: true,
    limits: {
      maxEnabledRepos: 50,
      maxMembers: 50,
      reviewsPerMonth: 1500,
      agentRunsPerMonth: 1000,
      insightsHistoryDays: 90,
      maxCustomGuidelines: 100,
      maxChangedLinesPerReview: 100_000,
      hostedModelRunsPerMonth: 400,
    },
    highlights: [
      "CI Fixer & weekly Dependabot/Renovate bundler",
      "On-demand SOC 2 compliance diff scans (@cucabot compliance & CLI)",
      "Shared rules repo sync & org-wide memory norms",
      "Jira, ClickUp & Notion workflow integrations",
    ],
  },
  {
    tier: "business",
    name: "Business",
    tagline: "Custom limits, bespoke entitlements, and dedicated onboarding for larger orgs.",
    monthlyPriceUsd: null,
    yearlyPriceUsd: null,
    contactSales: true,
    limits: {
      maxEnabledRepos: null,
      maxMembers: null,
      reviewsPerMonth: null,
      agentRunsPerMonth: null,
      insightsHistoryDays: 365,
      maxCustomGuidelines: null,
      maxChangedLinesPerReview: null,
      hostedModelRunsPerMonth: null,
    },
    highlights: [
      "All Pro capabilities with custom volume limits",
      "365-day engineering insights history",
      "Per-installation overrides & tailored onboarding",
      "Self-hosted deployment guidance & priority support",
    ],
  },
];

export const SUPPORTED_LANGUAGES = [
  "TypeScript",
  "TSX",
  "JavaScript",
  "Python",
  "Go",
  "Java",
  "Rust",
] as const;

export const SUPPORTED_PROVIDERS = [
  { provider: "anthropic", name: "Anthropic", auth: "BYOK API key" },
  { provider: "openai", name: "OpenAI", auth: "BYOK API key" },
  { provider: "gemini", name: "Google Gemini", auth: "BYOK API key" },
  { provider: "github-models", name: "GitHub Models", auth: "Sign in with GitHub" },
  { provider: "vertex", name: "Google Vertex AI", auth: "Sign in with Google" },
  { provider: "chatgpt", name: "ChatGPT plan", auth: "Connect ChatGPT Plus/Pro" },
  { provider: "openrouter", name: "OpenRouter", auth: "Connect or BYOK API key" },
  { provider: "opencode-go", name: "OpenCode Go", auth: "BYOK API key" },
  { provider: "ollama", name: "Ollama", auth: "Local, no key" },
  { provider: "openai-compatible", name: "OpenAI-compatible", auth: "Custom base URL" },
] as const satisfies ReadonlyArray<{
  readonly provider: ProviderId;
  readonly name: string;
  readonly auth: string;
}>;

export const PR_COMMANDS = [
  { command: `@${BRAND.botAlias} review`, effect: "Review changes since the last review" },
  { command: `@${BRAND.botAlias} full review`, effect: "Re-review the entire pull request" },
  {
    command: `@${BRAND.botAlias} fix this`,
    effect: "Commit a minimal fix directly to the PR branch",
  },
  {
    command: `@${BRAND.botAlias} compliance`,
    effect: "Run a security & SOC 2 compliance diff scan",
  },
  { command: `@${BRAND.botAlias} summary`, effect: "Regenerate the sticky PR walkthrough summary" },
  {
    command: `@${BRAND.botAlias} release notes`,
    effect: "Draft features, fixes, and breaking notes",
  },
  {
    command: `@${BRAND.botAlias} remember <rule>`,
    effect: "Teach the team a rule that every review follows",
  },
  {
    command: `@${BRAND.botAlias} <question>`,
    effect: "Answer with diff, code graph, and team memory",
  },
] as const;

export const CLI_SNIPPETS = {
  install: cliInstallCommand(),
  claudePlugin: `claude plugin marketplace add ${BRAND.githubRepo}\nclaude plugin install ${BRAND.name}@${BRAND.name}`,
  mcpServer: `${BRAND.cliCommand} mcp`,
  localReview: `${BRAND.cliCommand} review --agent\n${BRAND.cliCommand} graph --branch origin/main`,
  docker: `cp .env.example .env\n# Add GitHub App credentials, ENCRYPTION_KEY, BETTER_AUTH_SECRET, PUBLIC_URL\ndocker compose up -d --build --wait`,
} as const;

export const LANDING_FAQS: ReadonlyArray<{
  readonly question: string;
  readonly answer: string;
}> = [
  {
    question: "How is cucabot different from diff-only AI code reviewers?",
    answer:
      "Most reviewers only read 3-line diff hunks in isolation. cucabot reads enclosing functions, file imports, deleted lines, and an on-the-fly tree-sitter code graph across TypeScript, TSX, JavaScript, Python, Go, Java, and Rust—resolving tsconfig path aliases and monorepo workspace packages. Candidate findings then go through a fast verification pass to disprove false positives before anything is posted.",
  },
  {
    question: "Is our source code used to train AI models?",
    answer:
      "No. cucabot never uses your source code, diffs, pull request comments, or learned review memory to train models. You control which model provider processes diffs—either via your own API keys (OpenAI, Anthropic, Gemini, OpenRouter, or local Ollama), GitHub Models, or your own Google Cloud Vertex AI project—so your existing provider data agreements apply.",
  },
  {
    question: "Can we self-host cucabot on our own infrastructure?",
    answer:
      "Yes. cucabot ships with a single-command Docker Compose setup (PostgreSQL + API worker + web dashboard) and two-app Dokploy blueprints. In self-hosted mode without Polar billing configured, all features and limits are unlimited and vault-backed API keys and integration secrets stay inside your own database encrypted with AES-256-GCM (with OAuth tokens encrypted separately by Better Auth).",
  },
  {
    question: "How does cucabot avoid noisy, repetitive PR comments?",
    answer:
      "A skeptic verification pass filters weak findings before posting, inline comments are capped calmly with a scannable Findings at a Glance table, and fixed GitHub threads auto-resolve on subsequent pushes. Reacting with a thumbs-down or dismissing a finding in the dashboard distills into 'do not flag' memory so noise stays gone, and admins can dry-run new guidelines on past PRs before rolling them out.",
  },
  {
    question: "Which AI models and providers are supported?",
    answer:
      "You can configure separate review and fast models per organization or per repository using Anthropic (with shared-prefix prompt caching), OpenAI, Google Gemini, OpenRouter, Ollama, any OpenAI-compatible endpoint, GitHub Models (via GitHub sign-in), or Google Vertex AI (via Google sign-in), with token and cost-per-PR analytics built into Insights.",
  },
  {
    question: "How do the Bun CLI, MCP server, and Agent Skill work with coding agents?",
    answer:
      "Run cucabot mcp to expose review, code-graph impact, security scan, and codebase Q&A directly as native MCP tools in Claude Code, Cursor, Codex, Windsurf, Antigravity, and T3 Code. Every PR review comment also includes a collapsible 'Prompt for AI agent' block, and the thin Bun CLI supports browser-once login and headless CI tokens.",
  },
  {
    question: "How are repositories enabled and protected against prompt injection?",
    answer:
      "Repositories are strictly opt-in and off by default until an admin enables them in the dashboard or CLI. Configuration (.cucabot.json) and directory-scoped REVIEW.md guidelines are always read exclusively from the repository base branch—never from untrusted pull request branches.",
  },
];

export const LEGAL_EFFECTIVE_DATE = "December 21, 2026";
export const LEGAL_EFFECTIVE_ISO = "2026-12-21";
