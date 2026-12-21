# cucabot

**AI code review for GitHub that knows your codebase.** cucabot reviews every pull request with a
code graph of your repository, learns your team's conventions from resolved review threads, and
runs on your own model key, either in our cloud or on your own server.

**[Install on GitHub, free](https://github.com/apps/cuca-bot/installations/new)** ·
[Website & pricing](https://cucabot.com/#pricing) ·
[Self-host with Docker](#self-hosting-with-docker) ·
[See a real review](https://github.com/Quinntas/cucabot/pull/37#pullrequestreview-6433651768)

<a href="https://github.com/Quinntas/cucabot/pull/37#pullrequestreview-6433651768"><img src="docs/brand/screenshots/review-example.png" alt="A cucabot review on a pull request: merge risk, the code that depends on the change, and a suggestion to split the PR" width="520"></a>

## Why cucabot

- **Your model, your bill.** Bring a key for Anthropic, OpenAI, Gemini and others, or sign in with
  GitHub Models, Google Vertex AI, or your ChatGPT plan. No markup on tokens.
- **A flat price per organization.** Plans are priced per GitHub organization, not per developer or
  per review. The Free plan covers small projects.
- **Self-host for free.** One Docker Compose file. The source is available under the
  [Functional Source License](LICENSE.md), which becomes Apache 2.0 two years after each release.
- **Reviews that know the code.** A tree-sitter code graph shows what depends on the change; review
  memory learns from the threads your team resolves, so the same nit doesn't come back.
- **Beyond comments.** Merge risk and auto-approval policy, a CI fixer, `@cucabot fix this`,
  dependency and supply-chain checks, and a fix-all prompt for Claude Code, Codex, or Cursor.

## How it's built

- **Backend:** Bun workspaces, Effect 4, Drizzle (Postgres), Better Auth, TypeScript 7.
- **Dashboard:** TanStack Start, Router, Query, Table, and Form, with shadcn/ui on Tailwind CSS v4.
- **CLI & Skill:** Thin Bun CLI (`cucabot`) + Agent Skill (`skills/cucabot/SKILL.md`) for Claude Code, Cursor, Antigravity, Codex, and T3 Code.
- **Branding:** Single-file rebranding via [`brand.config.json`](brand.config.json) + `bun run brand:sync`.
- **Docs:** Brand, style guide, dashboard information architecture, and MCP server setup live in [`docs/`](docs/README.md).

## Features

| Area | What it does |
| --- | --- |
| **Per-repo opt-in & scoping** | Repositories are opt-in (off by default); configure settings, models, guidelines, memory, and integrations org-wide or per-repository via the sidebar scope picker, with copy-between-repos for memory and guidelines |
| **Reviews** | Full PR reviews (batched by LLM token budget, with configurable file, line and comment limits for very large PRs) · auto review on open (optional on push / draft / after CI) · combined correctness, security and design checks with separate finding verification · severity + blocker + confidence · committable suggestions · **Ready to Merge / Needs Changes** · checkbox re-review · optional approve / request changes · GitHub check run |
| **Evidence & merge policy** | Every finding carries an evidence grade (`reproduced` / `traced` / `likely` / `possible` / `speculative`); only blockers at or above `reviews.blockingEvidence` block the merge · merge risk score (low / medium / high) from size, sensitive paths, open findings, and dependency alerts · policy auto-approve (`approval.mode`: `off` / `shadow` / `on`) with severity, risk, path, author, and size limits, never approving the author's own PR |
| **Hand off to a coding agent** | Every review with open findings includes a copyable **fix-all prompt** for Claude Code, Codex, or Cursor (also on the review page and via `cucabot pr prompt <n>`) |
| **Routing** | Optional `size/*` and `risk/*` labels · reviewer suggestions or requests from CODEOWNERS, git history, and code-graph dependents · split suggestion for very large PRs (suggestions come on the first review and don't ping anyone) |
| **Summaries** | Sticky PR summaries (`basic` default, optional `detailed` walkthrough). The summary prompt reads up to 20,000 characters of patches for `basic` and 40,000 for `detailed`; larger PRs share that budget across files, so each file contributes its first edits. The posted summary still lists every changed file. |
| **Noise control & threads** | Sensitivity (`low`/`medium`/`high`) · skip globs · excluded labels/users · resolve a thread or react 👎 to dismiss · suppress repeated issues · outside-diff findings · optional automatic follow-up replies in the same review thread (`reviews.replyToThreads`) |
| **Code graph** | tree-sitter (TS/TSX/JS/Python/Go/Java/Rust/C#/C/C++/PHP/Ruby) symbols, imports, calls, heritage, test links · incremental re-index on push · callers, outbound definitions, import dependents, and related tests injected into every review · the dashboard lists languages it can't graph yet (Kotlin, Swift, …), which are still reviewed |
| **Guidelines** | Directory-scoped `REVIEW.md` (deeper wins) · instruction files written for other AI tools (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, Cursor / Claude / Windsurf rules, Copilot instructions) · file-pattern instructions · org-wide or per-repo shared rules repo (owner / pick / excluded) · read from the base branch only |
| **Review memory** | Learns immediately when a review thread with replies is resolved (even if the PR is never merged) and from fixed findings on merged PRs · findings fixed in a later push reinforce the memories behind them · confidence grows with repetition · aging / archived / protected lifecycle · org-wide norms promoted from ≥2 repos · optional approval queue for new rules · lessons from CODEOWNERS owners weigh more · learns from bugs human reviewers caught that the bot missed · dismissals weaken the rules behind them · per-rule usage and hit rate · `@cucabot remember <rule>` |
| **External context** | Optional MCP servers (tool allowlist per server) and web search (Brave or Tavily) consulted before the review; results are passed to the reviewer as untrusted reference · MCP URLs that resolve to loopback or private networks are refused unless `RESEARCH_ALLOW_PRIVATE_NETWORKS=true` (self-hosted) |
| **Agents** | CI fixer (logs → root cause → minimal patch → commit) · review fixer (`fix this`) · weekly Dependabot/Renovate bundle · release notes · SOC 2 compliance scan · PR thread Q&A |
| **Security** | Deterministic secret scanner on added lines (provider tokens, keys, connection strings, high-entropy assignments) · OSV vulnerability and malware lookup for added or upgraded dependencies · license deny / allow gate · install-script and typosquat checks on new packages · IaC rules for Dockerfiles, Kubernetes, Terraform, and GitHub Actions |
| **Integrations** | Jira issue-key validation · ClickUp task validation · Notion PR summary sync · weekly Slack digest |
| **CLI & Agent Skill** | Thin Bun client with browser-once login (90-day token) for local reviews, summaries, security scans, code-graph impact, codebase Q&A, remote PR commands, and repo enable/disable |
| **Insights & orgs** | PR cycle time, activity log, contributors, **resolution rate** (was each finding actually fixed by merge, checked against the final code), finding acceptance rate by category and severity with calibration suggestions (mute noisy categories, adjust sensitivity), agent runs, model usage, and organization member management |
| **Operations** | Monthly LLM spend cap with a warning banner (switch to the fast model or pause when over) · `/health` and Prometheus `/metrics` · webhook delivery list with redeliver · hourly and startup catch-up of missed pull request events · rate limits on CLI LLM calls and bad webhook signatures · audit log of settings, secret, credential, member, and repository changes |

Review prompts label short additions by line and longer ones by ranges of up to 16 lines.
Code graph excerpts omit lines the diff already shows. For oversized JavaScript and CSS patches,
Cuca marks long exact matches between paired minified lines with an ellipsis and retains edits on
both sides. Deterministic scanners and independent finding verification still use the original
inputs.

## PR Commands

| Command | Effect |
| --- | --- |
| `@cucabot review` | Review changes since the last review |
| `@cucabot full review` / check `re-review this PR` box | Review the whole PR |
| `@cucabot summary` | Regenerate the sticky summary |
| `@cucabot release notes` | Generate features / improvements / fixes / breaking notes |
| `@cucabot remember <rule>` | Teach a repository rule (write access required; may wait for approval) |
| `@cucabot compliance` | Run a security / SOC 2 compliance scan of the diff |
| `@cucabot fix this` (reply to a review comment) | Commit the fix to the PR branch |
| `@cucabot <question>` | Answer using the thread, diff, code graph, and team memory |
| `@cucabot help` | List available commands |

When **Reply to review thread follow-ups** (`reviews.replyToThreads`) is enabled, replying directly
to any cucabot review comment automatically posts a follow-up answer in the same thread without
needing `@cucabot`.

## Thin Bun CLI & Agent Skill

The CLI is a thin client: it sends only your local diff and changed file snapshots to your
self-hosted server, where models, repo guidelines, memory, and the code graph run.

```bash
# Install standalone native binary (recommended — no Bun or Node required)
curl -fsSL https://raw.githubusercontent.com/Quinntas/cucabot/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
# Windows PowerShell:
# irm https://raw.githubusercontent.com/Quinntas/cucabot/main/scripts/install.ps1 | iex

# Or install globally with Bun (uses pre-bundled standalone CLI)
bun install -g github:Quinntas/cucabot

# Or compile & install the standalone binary from a local checkout
bun skills/cucabot/scripts/install.ts

# Authenticate once in your browser (stores a 90-day personal token)
cucabot login --server https://cucabot.com

# Check auth & detected repository
cucabot status

# Pull agent-friendly documentation offline (Markdown or JSON)
cucabot docs
cucabot docs --list --json
cucabot docs mcp
cucabot docs --full

# Local repository workflows (add --json for machine-readable output)
cucabot review --agent
cucabot review --branch origin/main
cucabot security --branch origin/main
cucabot summary --branch origin/main
cucabot graph --branch origin/main
cucabot ask "What could break if I change token verification?"

# Manage repositories & trigger remote PR jobs
cucabot repos list
cucabot enable Quinntas/cucabot
cucabot disable Quinntas/cucabot
cucabot pr review 42

# Hand every open finding on PR 42 to a coding agent
claude "$(cucabot pr prompt 42)"

# Mint a headless CI token
cucabot setup ci --label "GitHub Actions" --ttl 180
```

### Claude Code / Agent Skill installation

```bash
claude plugin marketplace add Quinntas/cucabot
claude plugin install cucabot@cucabot
```

Other coding agents (Cursor, Antigravity, Codex, T3 Code) can load
[`skills/cucabot/SKILL.md`](skills/cucabot/SKILL.md) directly, run `cucabot docs` offline, or fetch
agent-readable docs without authentication from:

- `https://cucabot.com/llms.txt` (concise index)
- `https://cucabot.com/llms-full.txt` (complete single-file Markdown)
- `https://cucabot.com/skill.md` (Agent Skill with frontmatter)
- `https://cucabot.com/docs.json` (structured JSON reference)
- `https://cucabot.com/docs/<topic>.md` (`quickstart`, `cli`, `workflow`, `mcp`, `config`, `guidelines`, `pr`, `ci`, `skill`)

## Models: BYOK or Your Own Account

| Provider | Auth | Notes |
| --- | --- | --- |
| `openai`, `anthropic`, `gemini`, `openrouter`, `ollama`, `openai-compatible`, `opencode-go` | API key (encrypted at rest with `ENCRYPTION_KEY`) | `ollama` needs no key; `openai-compatible` needs a base URL; `opencode-go` uses an [OpenCode Go](https://opencode.ai/docs/go) Console key (service-account keys suit a shared bot) |
| `openrouter` | Connect OpenRouter | [OAuth PKCE](https://openrouter.ai/docs/guides/overview/auth/oauth) → a user-controlled OpenRouter API key, stored like any other key |
| `chatgpt` | Connect ChatGPT plan | [Sign in with ChatGPT plan usage](https://developers.openai.com/siwc) → Responses API billed to the user's Plus/Pro plan allowance |
| `github-models` | Sign in with GitHub | User token of the GitHub App → `models.github.ai` |
| `vertex` | Sign in with Google | `cloud-platform` scope (offline) → Vertex AI OpenAI-compatible endpoint (`options.project`, optional `location`) |

**Connecting accounts.** OpenRouter sends the browser back to `PUBLIC_URL/api/connect/callback/openrouter`,
which stores the key and returns to the Models page. The started flow is sealed in an HttpOnly cookie, so the
callback only works in the browser that started it. **Disconnect** on each card removes what the connect
flow created in that scope (and revokes ChatGPT tokens); disconnecting a GitHub or Google account unlinks it
and removes the model credentials bound to it.

**ChatGPT plan.** OpenAI's open-source plan-usage flow only redirects to `http://127.0.0.1:1455/auth/callback`.
When the browser runs on the same machine as the server, cucabot listens there and forwards the sign-in to
`PUBLIC_URL/api/connect/callback/chatgpt`, so you land back on the Models page with the plan connected. This
relay is on by default when `PUBLIC_URL` is `localhost` or `127.x`; set `CHATGPT_CALLBACK_RELAY=true|false` to
override. The relay binds the server's own loopback, so it doesn't reach a browser outside a Docker
container. On a hosted server the browser shows an error page
at `127.0.0.1:1455` instead: paste that URL into the dialog (it connects as soon as you paste). The PKCE
verifier stays on the server. Tokens are encrypted at rest and refreshed under a per-credential Postgres
advisory lock, because refresh tokens rotate. Requests use `store: false`. Plan limits apply: users can cap
the app's weekly share in ChatGPT Settings → Usage, and a reached limit fails the job with a clear message.
OpenAI's docs cover a user's plan on their own machine or server. Check OpenAI's terms before you let one
person's plan serve a whole organization's reviews.

Each credential stores a `reviewModel` and an optional `fastModel` (summaries, release notes, memory),
plus model options per tier where the model supports them: reasoning **effort** (Claude 4.6+, GPT-5+ /
o-series, Gemini 3+, OpenRouter, Ollama `gpt-oss`), **fast mode** (Claude Opus 5.5 / Fable 5.2 /
Mythos 5.2 `speed: "fast"`; OpenAI and ChatGPT plan priority processing) and **thinking** (Claude
Haiku 4.5). Unsupported options are dropped before a request, so a `.cucabot.json` model override never sends
an option its model rejects.
Credentials can be scoped org-wide or per-repository; `.cucabot.json` can also override `models.review` and `models.fast`.

## Architecture

Deeper notes: [review pipeline](docs/architecture/review-pipeline.md), [job queue](docs/architecture/job-queue.md), and [memory lifecycle](docs/architecture/memory-lifecycle.md).

```text
brand.config.json        centralized product, CLI, env, token, and skill names
scripts/sync-brand.ts    syncs brand.config.json into package.json, skill, and plugin manifests
skills/cucabot/          Agent Skill (SKILL.md + Bun installer script)
.claude-plugin/          Claude Code plugin & marketplace manifests
apps/
  server                 composition root only: Effect layers + role (server | worker | all)
  web                    dashboard (TanStack Start): routes, shadcn components, /api/* & /webhooks/* proxy
  cli                    thin Bun CLI entrypoint
packages/
  contract               API schemas, brand config, CLI schemas, and .cucabot.json schema
  ui                     shadcn/ui components, theme hook, and Tailwind v4 tokens
  client                 typed REST client (cookie + Bearer), TanStack Query keys, Better Auth client
  cli                    CLI argument parser, credentials store, git diff helpers, browser OAuth login
  core                   shared pure helpers (text, globs, ids, errors)
  config                 env config (Effect Config) + repo config resolution
  db                     Drizzle schema, Effect Postgres driver, SQL migrations
  jobs                   Postgres job queue (SKIP LOCKED, backoff, dedupe), worker, cron
  github                 App JWT + cached installation tokens, typed REST client, webhooks, diff parser, checkout
  auth                   Better Auth (GitHub/Google) + CLI Bearer token auth + AES-GCM vault
  tenancy                installations, repos (opt-in), members, scoped org/repo settings
  credentials            encrypted model credentials & OAuth account token refresh
  llm                    model routing + official provider clients
  code-graph             tree-sitter parser, symbol/edge graph, incremental indexer, context builder
  guidelines             REVIEW.md discovery, pattern rules, shared rules sync
  memory                 thread & PR feedback extraction, lifecycle maintenance, norm promotion
  security               deterministic secret scanner + compliance scan
  review                 planning, batching, review and verification, post-processing, Optibot-style rendering
  agents                 Q&A thread responder, review fixer, CI fixer, dependency bundler, release notes
  integrations           Jira, ClickUp, Notion, and Slack integrations
  insights               cycle time, finding acceptance, contributor & agent metrics
  commands               PR comment command & checkbox parser
  automations            webhook router, job handlers, schedules
  http                   REST API router (dashboard + CLI endpoints) & webhook endpoint
```

## Self-Hosting with Docker

### 1. Create a GitHub App

**One click:** run `bun run setup:github-app --public-url <PUBLIC_URL>` (add `--org <login>` for an
organization). It opens GitHub with the permissions and events below filled in, then writes
`GITHUB_APP_ID`, the private key, webhook secret, and OAuth client to `.env`. Add `--print` to print
them instead, or `--github-url https://HOST` for GitHub Enterprise Server.

**By hand:** in GitHub → **Settings → Developer settings → GitHub Apps → New GitHub App**:

- **Callback URL:** `<PUBLIC_URL>/api/auth/callback/github`
- **Webhook URL:** `<PUBLIC_URL>/webhooks/github` (for local testing, you can forward webhooks with `smee.io`)
- **Repository permissions:** Contents **RW**, Pull requests **RW**, Issues **RW**, Checks **RW**, Actions **R**, Commit statuses **R**, Metadata **R**
- **Organization permissions:** Members **R**
- **Account permissions:** Email addresses **R** (required for GitHub sign-in with a private email), Models **R** *(optional, for GitHub Models sign-in)*
- **Subscribe to events:** Pull request, Pull request review, Pull request review comment, Pull request review thread, Issue comment, Workflow run, Push

For an existing GitHub App, open **Permissions & events** and set **Email addresses** to
**Read-only** under **Account permissions**. Users who already authorized cucabot should sign
in with GitHub again and approve the updated permission when prompted. Their email can stay
private on GitHub. [GitHub App reauthorization](https://docs.github.com/en/apps/using-github-apps/approving-updated-permissions-for-a-github-app)

*(Optional)* For Google / Vertex AI sign-in, create a Google OAuth client with redirect `<PUBLIC_URL>/api/auth/callback/google` and enable the Vertex AI API.

### 2. Configure `.env` and start

```bash
cp .env.example .env
# Fill in GitHub App credentials, ENCRYPTION_KEY, AUTH_SECRET, and PUBLIC_URL
docker compose up -d --build --wait
```

Migrations run automatically on startup. Services listen on:
- Dashboard (and `/api/*` + `/webhooks/*` proxy): `http://localhost:3091` (`WEB_PORT`)
- API server: `http://localhost:3000` (`SERVER_PORT`)
- Postgres: `127.0.0.1:5432`

Optional Cloudflare Tunnel profiles are included in [`docker-compose.yml`](docker-compose.yml):
- Named tunnel: `docker compose --profile tunnel up -d` (requires `CLOUDFLARE_TUNNEL_TOKEN`)
- Quick tunnel: `docker compose --profile quick-tunnel up -d`

### Deploying on Dokploy (Two Applications, e.g. `https://cucabot.com`)

Create one PostgreSQL database service and **two separate Dokploy Applications** pointing to the same Git repository (both with **Docker Context Path** `.`):

1. **PostgreSQL service** (`postgres:17-alpine`) — copy its internal connection URL.
2. **Server application (`cucabot-server`)**
   - **Build Type:** Dockerfile
   - **Docker File:** `apps/server/Dockerfile`
   - **Docker Context Path:** `.`
   - **Container Port:** `3000` (internal only — does not need a public domain)
   - **Volume Mount:** mount persistent storage at `/data/cache` (for git clones / code-graph indexing)
   - **Env vars:** `DATABASE_URL`, `PUBLIC_URL=https://cucabot.com`, `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (optional: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TRUSTED_ORIGINS`)
3. **Web application (`cucabot-web`)**
   - **Build Type:** Dockerfile
   - **Docker File:** `apps/web/Dockerfile`
   - **Docker Context Path:** `.`
   - **Container Port:** `3001`
   - **Domain:** `https://cucabot.com` (HTTPS via Traefik)
   - **Env vars:** `PORT=3001`, `CUCABOT_API_URL=http://<server-app-internal-hostname>:3000` (same-origin `/api/*` and `/webhooks/*` proxy to the server app)
4. **GitHub App URLs:**
   - Callback URL: `https://cucabot.com/api/auth/callback/github`
   - Webhook URL: `https://cucabot.com/webhooks/github`

### Local development (without app containers)

```bash
docker compose up -d postgres
cp .env.example .env
bun install
bun run dev          # API server & worker on :3000
bun run dev:web      # Dashboard on :3091 (proxies /api/* and /webhooks/* to CUCABOT_API_URL)
```

## Dashboard

Sign in with GitHub or Google, click **Sync installations**, and enable the repositories you want
cucabot to monitor. Use the **Scope** selector in the sidebar to switch between **All repositories**
(org defaults) and any individual repository.

| Page | Purpose |
| --- | --- |
| **Overview** | First-run checklist · KPIs (7/14/30/90d): PRs, time to first review/merge, findings, acceptance rate, severity/category breakdown, contributors · severity calibration with one-click suggestions |
| **Impact** | Resolution rate, blockers fixed, findings shipped unaddressed, raised-vs-fixed trend, breakdown by severity and category, recent fixes, and learned-rule hit rates |
| **Activity** | Live feed of review, summary, Q&A, memory, CI fix, and indexing runs |
| **Repositories** | Opt-in enable/disable toggle per repo, code-graph status, manual re-index, and **Dry run**: review any past or open PR with the current settings without posting to GitHub |
| **Settings** | Reviews (triggers, sensitivity, approvals, thread follow-ups), exclusions, agents & summaries, code graph, merge policy, routing, security, context & memory (org or per-repo) |
| **Models** | Connect GitHub/Google accounts, add API keys or account credentials, pick review & fast models and their effort / fast mode (org or per-repo) |
| **Guidelines** | Shared rules repo, rule modes (`pick` / `always` / `excluded`), copy rules across repos |
| **Memory** | Learned repo & org-norm patterns: approve pending rules, edit, pin, disable, archive, or copy across repos, with per-rule usage and hit rate |
| **Integrations** | Jira, ClickUp, Notion, Slack, web search, and MCP server settings & encrypted secrets (org or per-repo) |
| **Members** | Invite team members and manage admin/member roles |
| **Operations** | Monthly LLM spend and cap, recent webhook deliveries with redeliver, and the audit log |
| **CLI Tokens** | Personal and CI token management |
| **Docs** | Repository setup, in-repo guidelines, CLI installation, MCP server, and Agent Skill commands |

## Repository Config (`.cucabot.json`)

Read from the repository's base branch. Overrides org defaults and per-repo dashboard overrides.

```jsonc
{
  "reviews": {
    "auto": true,
    "onPush": false, // reviews start 30s after the last push; a newer push cancels the pending or running review
    "onDraft": false,
    "afterWorkflow": false,
    "allowApprove": false,
    "requestChanges": false,
    "codeSuggestions": true,
    "outsideDiffComments": false,
    "suppressRepeated": false,
    "replyToThreads": false,
    "sensitivity": "medium",
    "mutedCategories": [], // drop findings in these categories (blockers still show), e.g. ["style"]
    "skipFiles": [],
    "excludedLabels": [],
    "excludedUsers": [],
    // Review limits for very large PRs. Anything left out is listed in the review; 0 turns a limit off.
    "maxFiles": 150, // files reviewed per pass
    "maxFileLines": 2000, // files with more changed lines are skipped (usually generated)
    "maxTotalLines": 15000, // changed-line budget per pass
    "maxComments": 30, // inline comments; blockers and the most severe findings go first
    "blockingEvidence": "traced" // weakest evidence a blocker needs: "reproduced" | "traced" | "likely"
  },
  "summary": { "auto": true, "level": "basic" },
  "guidelines": {
    "files": [],
    "autoDetect": ["**/REVIEW.md"],
    "agentInstructions": true, // also read AGENTS.md, CLAUDE.md, GEMINI.md, .cursorrules, Copilot instructions
    "patterns": [{ "pattern": "**/migrations/*.sql", "instructions": "No destructive migrations." }]
  },
  "models": { "review": "anthropic:claude-sonnet-4-6", "fast": "claude-haiku-4-5" },
  "agents": {
    "ciFixer": false,
    "reviewFixer": true,
    "dependencyBundler": false,
    "securityScan": true,
    "maxCiFixAttempts": 2
  },
  "codeGraph": { "enabled": true, "depth": 2, "contextTokens": 12000, "maxFileBytes": 400000 },
  "integrations": {
    "jiraValidation": false,
    "slackDigest": false,
    "clickupValidation": false,
    "notionSync": false
  },
  "approval": {
    "mode": "off", // "shadow" records the decision without approving; "on" approves
    "maxRisk": "low",
    "minBlockingSeverity": "medium",
    "neverApprovePaths": ["**/auth/**", "**/migrations/**", ".github/workflows/**"], // defaults include more
    "neverApproveAuthors": ["*[bot]"],
    "maxChangedLines": 400
  },
  "routing": { "labels": false, "reviewers": "off", "maxReviewers": 2, "splitNudge": true, "splitNudgeLines": 1000 },
  "security": {
    "dependencies": true,
    "supplyChain": true,
    "iac": true,
    "blockOn": "critical",
    "licenseDeny": ["AGPL", "SSPL", "BUSL"],
    "licenseAllow": []
  },
  "research": { "mcp": false, "webSearch": false, "maxCalls": 4 },
  "memory": { "requireApproval": false, "codeOwnerWeight": 2, "learnFromMissed": true }
}
```

## Renaming the Project

Edit [`brand.config.json`](brand.config.json) (name, display name, CLI binary/package, GitHub repo,
env/token prefixes, comment marker, config filename) and run:

```bash
bun run brand:sync
```

This updates `package.json`, `apps/cli/package.json`, the Agent Skill (`SKILL.md` + installer), and
`.claude-plugin/` manifests automatically.

## REST API

Accepts either Better Auth session cookies or `Authorization: Bearer <cli-token>`. Scoped endpoints
accept `?repoId=<id>` for per-repository overrides.

| Method & path | Purpose |
| --- | --- |
| `POST /api/auth/sign-in/social` | Sign in with GitHub or Google |
| `GET /api/me` · `POST /api/installations/sync` · `GET /api/installations` | Session, GitHub sync, list installations |
| `GET /api/installations/:id/repositories` · `PATCH …/repositories/:repoId` · `POST …/reindex` | List, enable/disable, and re-index repositories |
| `GET\|PUT /api/installations/:id/settings` | Scoped org/repo settings (`defaults`, `sharedRules`, `jira`, `clickup`, `notion`) |
| `PUT\|DELETE /api/installations/:id/secrets/:name` | Encrypted secrets (`jira_token`, `slack_webhook_url`, `clickup_token`, `notion_token`) |
| `GET /api/installations/:id/credentials` · `POST …/api-key` · `POST …/account` · `POST …/:cid/default` · `DELETE …/:cid` | Scoped model credentials |
| `GET /api/installations/:id/memories` · `PATCH …/:mid` · `POST …/:mid/copy` · `POST …/copy-all` | Review memory management & cross-repo copy |
| `GET\|PATCH\|DELETE /api/installations/:id/shared-rules` · `POST …/remap` · `POST …/copy` | Shared rules & cross-repo copy |
| `GET\|POST /api/installations/:id/members` · `PATCH\|DELETE …/members/:userId` | Organization member & invite management |
| `GET /api/installations/:id/insights?days=30` · `GET …/runs` | Insights and agent runs |
| `POST /api/installations/:id/repositories/:repoId/dry-run` | Review a PR without posting to GitHub (admin) |
| `GET /api/installations/:id/spend` · `GET …/audit-log` · `GET …/webhook-deliveries` · `POST …/webhook-deliveries/:deliveryId/redeliver` | Spend status, audit log, and webhook deliveries (admin, except spend) |
| `GET /health` · `GET /metrics` | Dependency health (503 when the database is down) and Prometheus metrics (`Authorization: Bearer $METRICS_TOKEN` when set) |
| `GET\|POST /api/cli/tokens` · `DELETE /api/cli/tokens/:tokenId` | Personal & CI CLI token management |
| `POST /api/cli/resolve-repo` · `POST /api/cli/{review,summary,compliance,ask,graph/impact,pr}` | Thin CLI server execution endpoints |

## Development

```bash
bun run check          # oxfmt --check · oxlint --type-aware · tsc (TS 7 strict) · bun test
bun run test:e2e       # Playwright smoke tests for the dashboard (first run: bunx playwright install chromium)
bun run format         # oxfmt
bun run cli -- --help  # run CLI from source
bun run brand:sync     # sync brand.config.json to generated manifests & skill
bun run db:generate    # generate Drizzle SQL migration after schema changes
TEST_DATABASE_URL=postgres://… bun test   # include Postgres integration tests
```

## License

cucabot is released under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE.md) (FSL-1.1-ALv2).

- **Free to use:** read, modify, and self-host it for your own team or company, for education or research, or while providing professional services to a licensee.
- **Not allowed:** offering it, or something substantially similar built from it, as a commercial product or hosted service that competes with cucabot.
- **Becomes Apache 2.0:** each version is also licensed under Apache 2.0 two years after it is released.
