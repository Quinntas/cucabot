<img src="assets/icon.svg" width="64" height="64" alt="">

# cucabot

A self-hosted AI code reviewer for GitHub. Bring your own model key, or sign in with your
GitHub (GitHub Models) or Google (Vertex AI) account. It reviews pull requests with a
code graph of the repository, learns from feedback your team acts on, fixes failing CI and
answers questions in PR threads.

- **Backend:** Bun workspaces, Effect 4, Drizzle (Postgres), Better Auth, TypeScript 7.
- **Dashboard:** TanStack Start, Router, Query, Table and Form, with shadcn/ui on Tailwind CSS v4.
- **Design:** brand, style guide, product references and dashboard information architecture are in [`docs/`](docs/README.md).

## Features

| Area | What it does |
| --- | --- |
| **Reviews** | Auto review on open / push (incremental) / draft / after CI · multi-pass (correctness, security, design) · severity + blocker + confidence · committable suggestions · **Ready to Merge / Needs Changes** · optional approve / request changes · check run |
| **Noise control** | Sensitivity (low/medium/high) · skip globs · excluded labels/users · resolve a thread or 👎 to dismiss forever · suppress repeated issues · outside-diff findings |
| **Code graph** | tree-sitter (TS/TSX/JS/Python/Go/Java/Rust) symbols, imports, calls, heritage, test links · incremental re-index on push · callers, outbound definitions, import dependents (recursive) and related tests injected into every review within a token budget |
| **Guidelines** | Directory-scoped `REVIEW.md` (deeper wins) · file-pattern instructions · org-wide shared rules repo (owner / pick / excluded, max 12 per review) · read from the base branch only |
| **Review memory** | Learns only from findings the author fixed (bugs, security, error handling) · confidence grows with repetition · aging / archived / protected lifecycle · org-wide norms promoted from ≥2 repos |
| **Agents** | CI fixer (logs → root cause → minimal patch → commit) · review fixer (`fix this`) · weekly Dependabot/Renovate bundle · release notes · SOC 2 compliance scan · PR Q&A |
| **Security** | Deterministic secret scanner on added lines (provider tokens, keys, connection strings, high-entropy assignments) |
| **Integrations** | Jira issue-key validation (title → branch) · weekly Slack digest |
| **Insights** | PR cycle time (first review / merge), activity, contributors, finding acceptance rate, agent runs, models |

### Commands (PR comments)

| Command | Effect |
| --- | --- |
| `#cucabot review` / `cucabot can you review this` | Review changes since the last review |
| `#cucabot full review` | Review the whole PR |
| `#cucabot summary` | Regenerate the sticky summary |
| `#cucabot release notes` | Features / improvements / fixes / breaking |
| `#cucabot compliance` | SOC 2 scan of the diff |
| `@cucabot fix this` (reply to a review comment) | Commit the fix to the branch |
| `@cucabot <question>` | Answer using the diff, graph and team memory |
| `#cucabot help` | List commands |

## Models: BYOK or your own account (official routes only)

| Provider | How | Notes |
| --- | --- | --- |
| `openai`, `anthropic`, `gemini`, `openrouter`, `ollama`, `openai-compatible` | API key (encrypted at rest with `ENCRYPTION_KEY`) | `ollama` needs no key; `openai-compatible` needs a base URL |
| `github-models` | Sign in with GitHub | User token of the GitHub App → `models.github.ai` |
| `vertex` | Sign in with Google | `cloud-platform` scope (offline) → Vertex AI OpenAI-compatible endpoint; needs `options.project` (+ `location`, default `global`) |

Each credential stores a `reviewModel` and an optional `fastModel` (summaries, notes, memory).
Repos can override with `models.review` / `models.fast` (`provider:model` or just a model name).

## Architecture

```
apps/server            composition root only: layers + role (server | worker | all)
apps/web               dashboard (TanStack Start): routes + app components, /api/* proxy, serve.ts
packages/
  contract             API request/response schemas + .cucabot.json schema, shared by server and web
  ui                   shadcn/ui components, theme hook and design tokens (globals.css)
  client               typed API client, TanStack Query options, Better Auth client, formatters
  core                 shared pure helpers (text, globs, ids, errors)
  config               env config (Effect Config) + .cucabot.json schema with defaults
  db                   Drizzle schema, Effect Postgres driver, migrations
  jobs                 Postgres job queue (SKIP LOCKED, backoff, dedupe), worker, cron
  github               App JWT + cached installation tokens, typed REST client, webhooks, diff parser, git checkout
  auth                 Better Auth (GitHub/Google, encrypted OAuth tokens) + AES-GCM vault
  tenancy              installations, repositories, members, org settings, secrets
  credentials          BYOK keys + account-based credentials, resolution with env fallback
  llm                  Effect AI providers (OpenAI-compatible, Anthropic), structured output, retries
  code-graph           tree-sitter parsing, graph store, graph queries, review context builder
  guidelines           REVIEW.md scoping, pattern rules, shared rules repo
  memory               learned patterns, lifecycle, norms
  security             secret scanner, SOC 2 compliance pass
  review               review pipeline, post-processing, verdict, rendering, summaries, stores
  commands             PR comment command parser
  agents               CI fixer, review fixer, dependency bundler, release notes, Q&A
  integrations         Jira, Slack
  insights             metrics + digest
  automations          webhook → actions routing, job handlers, schedules
  http                 webhook endpoint, Better Auth mount, REST API
```

Rules of the codebase: business logic lives in packages (the app only wires layers), domain logic
is pure functions, side effects are Effect services provided through Layers, errors are typed
(`Schema.TaggedError`), and all external input is decoded with `Schema`.

## Setup

### Docker + Cloudflare Tunnel (recommended)

The dashboard proxies both `/api/*` and `/webhooks/*` to the API server, so a single Cloudflare Tunnel pointing to `http://web:3001` exposes the dashboard, OAuth callbacks, and GitHub webhooks under one HTTPS URL (`PUBLIC_URL`).

1. **Copy env:** `cp .env.example .env` and fill in `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY`, and your GitHub App credentials (below).
2. **Choose a Cloudflare Tunnel mode:**
   - **Named tunnel (stable domain):** In Cloudflare Zero Trust → **Networks → Tunnels**, create a Cloudflared tunnel, copy its token into `CLOUDFLARE_TUNNEL_TOKEN` in `.env`, add a Public Hostname (e.g. `cucabot.yourdomain.com`) pointing to service `http://web:3001`, set `PUBLIC_URL=https://cucabot.yourdomain.com`, and start:
     ```sh
     docker compose --profile tunnel up -d --build
     ```
   - **Quick tunnel (no Cloudflare account or domain):** Start with the `quick-tunnel` profile to get a temporary `https://<random>.trycloudflare.com` URL:
     ```sh
     docker compose --profile quick-tunnel up -d --build
     docker compose --profile quick-tunnel logs -f cloudflared-quick
     ```
     Copy the printed `https://*.trycloudflare.com` URL into `PUBLIC_URL` in `.env`, update your GitHub App URLs, and restart the stack (`docker compose --profile quick-tunnel up -d`).
3. **GitHub App** (Settings → Developer settings → GitHub Apps):
   - Webhook URL: `PUBLIC_URL/webhooks/github`, secret = `GITHUB_WEBHOOK_SECRET`
   - Callback URL: `PUBLIC_URL/api/auth/callback/github` (user tokens expire + refresh: on)
   - Repository permissions: Contents **RW**, Pull requests **RW**, Issues **RW**, Checks **RW**, Actions **R**, Commit statuses **R**, Metadata **R**
   - Organization permissions: Members **R** (admin detection for the API)
   - Account permissions: Models **R** (only for GitHub Models sign-in)
   - Events: Pull request, Issue comment, Pull request review comment, Pull request review thread, Workflow run, Push (installation events are always sent)
4. **Google (optional):** OAuth client with redirect `PUBLIC_URL/api/auth/callback/google`; enable the Vertex AI API in the project you will use.

Migrations run automatically on startup. Local access is also bound on `127.0.0.1:${WEB_PORT:-3091}` (dashboard) and `127.0.0.1:${SERVER_PORT:-3000}` (API).

### Local development (without app containers)

1. Start Postgres only: `docker compose up -d postgres`
2. `cp .env.example .env`, fill it in, then `bun install` and `bun run dev` (API on `:3000`).
   Migrations run on startup (`bun run db:generate` after schema changes).
3. **Dashboard:** `PORT=3091 bun run dev:web` (proxies `/api/*` and `/webhooks/*` to `CUCABOT_API_URL`).
   For production: `bun run build:web && bun run start:web`.

### Dashboard

Sign in with GitHub or Google, then **Sync installations** to see the orgs your GitHub account can
manage (org admins get write access; members are read-only).

| Page | What you do there |
| --- | --- |
| Overview | KPIs for 7/14/30/90 days: PRs, time to first review, time to merge, findings, acted-on rate; findings by severity and category; agent runs; top contributors |
| Activity | Every agent run: reviews, summaries, CI fixes, indexing (auto-refreshes) |
| Repositories | Code-graph index status and re-index |
| Memory | Learned patterns, org norms and archived memories: edit, pin, disable, archive |
| Guidelines | Shared rules repo, rule modes (pick / always / excluded), `REVIEW.md` how-to |
| Models | Connect GitHub/Google accounts, add API keys or account credentials, choose the default |
| Integrations | Jira (issue-key validation) and Slack (weekly digest) |
| Settings | Org-wide review defaults (`.cucabot.json` in a repo overrides them) |

The dashboard is client-rendered behind sign-in. Every API response is decoded with
`@cucabot/contract`, so drift between server and client fails loudly instead of rendering wrong data.

### Repository config (`.cucabot.json`, read from the base branch)

```jsonc
{
  "reviews": {
    "auto": true, "onPush": true, "onDraft": false, "afterWorkflow": false,
    "allowApprove": false, "requestChanges": false, "codeSuggestions": true,
    "outsideDiffComments": false, "suppressRepeated": false, "sensitivity": "medium",
    "skipFiles": [], "excludedLabels": [], "excludedUsers": [], "maxFiles": 80, "maxComments": 25
  },
  "summary": { "auto": true, "level": "detailed" },
  "guidelines": {
    "files": [], "autoDetect": ["**/REVIEW.md"],
    "patterns": [{ "pattern": "**/migrations/*.sql", "instructions": "No destructive migrations." }]
  },
  "models": { "review": "anthropic:your-model", "fast": "your-fast-model" },
  "agents": { "ciFixer": false, "reviewFixer": true, "dependencyBundler": false, "securityScan": true, "maxCiFixAttempts": 2 },
  "codeGraph": { "enabled": true, "depth": 2, "contextTokens": 12000, "maxFileBytes": 400000 },
  "integrations": { "jiraValidation": false, "slackDigest": false }
}
```

Org-wide defaults use the same shape under `defaults` in the installation settings (API).

### REST API (session cookie from Better Auth)

| Method & path | Purpose |
| --- | --- |
| `POST /api/auth/sign-in/social` `{ "provider": "github" \| "google" }` | Sign in (Better Auth) |
| `GET /api/me` · `POST /api/installations/sync` · `GET /api/installations` | Session, sync memberships from GitHub, list installations |
| `GET /api/installations/:id/repositories` · `POST …/repositories/:repoId/reindex` | Repositories, rebuild the code graph |
| `GET\|PUT /api/installations/:id/settings` | Org settings: `defaults`, `sharedRules`, `jira` |
| `PUT\|DELETE /api/installations/:id/secrets/:name` | `jira_token`, `slack_webhook_url` |
| `GET /api/installations/:id/credentials` · `POST …/credentials/api-key` · `POST …/credentials/account` · `POST …/credentials/:cid/default` · `DELETE …/credentials/:cid` | Model credentials |
| `GET /api/installations/:id/memories` · `PATCH …/memories/:mid` | Review memory (edit, pin, disable, archive) |
| `GET\|PATCH\|DELETE /api/installations/:id/shared-rules` · `POST …/shared-rules/remap` | Shared rules (re-map limited to 3 / 10 min) |
| `GET /api/installations/:id/insights?days=30` · `GET …/runs?kind=&limit=` | Insights and agent runs |

## Development

```sh
bun run check       # oxfmt --check · oxlint --type-aware · tsc (TS 7, fully strict) · bun test
bun run format      # oxfmt
TEST_DATABASE_URL=postgres://… bun test   # also runs the Postgres integration tests
```
#   c u c a b o t  
 