---
name: cucabot
description: Run cucabot AI code reviews, security/compliance scans, code-graph impact analysis, PR summaries, and codebase Q&A on local diffs or remote PRs via the cucabot CLI. Use when the user asks to review local changes, scan for security or secrets, inspect blast radius, ask about the repository, or trigger PR actions.
---

# cucabot CLI Skill

Self-hosted AI code review that knows your codebase.

The `cucabot` CLI is a thin client: it collects only the local git diff and changed file snapshots and sends them to your cucabot server, where models, repo guidelines, memory, and the code graph execute.

## 1. Ensure the CLI is installed

Check if `cucabot` is available on `PATH`:

```bash
cucabot --version
```

If not installed, install the standalone binary (recommended — no runtime dependencies):

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/Quinntas/cucabot/main/scripts/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"

# Windows (PowerShell)
irm https://raw.githubusercontent.com/Quinntas/cucabot/main/scripts/install.ps1 | iex
```

Or install with Bun:

```bash
bun install -g github:Quinntas/cucabot
```

Or run the bundled skill installer script from this skill directory:

```bash
bun scripts/install.ts
```

## 2. Pull up-to-date docs anytime

The CLI bundles full agent-friendly documentation offline:

```bash
cucabot docs                 # concise overview + topic index
cucabot docs --list --json   # list topics as JSON
cucabot docs cli             # full CLI command reference
cucabot docs mcp             # MCP server setup & tool schemas
cucabot docs config          # .cucabot.json reference
cucabot docs --full          # complete single-file Markdown docs
```

When online without the CLI installed, fetch:
- `https://cucabot.com/llms.txt` (concise index)
- `https://cucabot.com/llms-full.txt` (complete Markdown docs)
- `https://cucabot.com/skill.md` (this skill file)
- `https://cucabot.com/docs.json` (structured JSON reference)

## 3. Ensure the user is authenticated

Check authentication status:

```bash
cucabot status --json
```

If exit code is non-zero (`"authenticated": false`):

- Interactive (browser-once login, persists a 90-day personal token):
  ```bash
  cucabot login --server https://cucabot.com
  ```
- Headless / CI (environment variables):
  ```bash
  export CUCABOT_API_URL="https://cucabot.com"
  export CUCABOT_API_KEY="cuca_..."
  ```

Never ask the user to paste secrets into chat; direct them to run `cucabot login` in their terminal or generate a CI token via `cucabot setup ci`.

## 4. Core commands

Always pass `--json` when you intend to parse results programmatically. All diff commands auto-detect `owner/repo` from `git remote origin` (override with `--repo owner/name`).

### Local code review

```bash
# Uncommitted changes (working tree + staged)
cucabot review --agent --json

# Staged changes only
cucabot review --staged --agent --json

# Branch diff vs base branch (e.g. main)
cucabot review --branch main --agent --json

# Unified diff / patch file
cucabot review --file changes.patch --agent --json
```

Exit codes: `0` when `verdict === "ready_to_merge"`, `2` when `verdict === "needs_changes"`.

### Security & compliance scan

Runs secret detection plus server-side security/compliance review:

```bash
cucabot security --branch main --json
```

Exit code `2` if secrets or findings are reported. When the diff is empty, `security` prints a plain-text `No changes to scan (...)` line and exits `0` (even with `--json`).

### Change summary

```bash
cucabot summary --branch main --json
```

When the diff is empty, `summary` prints a plain-text `No changes to summarize (...)` line and exits `0` (even with `--json`).

### Code-graph impact / blast radius

Inspect callers, callees, and symbol impact from the server's indexed code graph:

```bash
cucabot graph src/path/to/file.ts --json
# Or auto-detect changed files from current diff:
cucabot graph --branch main --json
```

### Ask the codebase

Answer architecture or change questions using server-side code graph, guidelines, and repo memory:

```bash
cucabot ask "What could break if I change token verification?" --branch main --json
```

### Remote PR actions

Trigger server-side jobs on an open GitHub pull request:

```bash
cucabot pr review 42 --json
cucabot pr review 42 --full --json
cucabot pr summary 42 --json
cucabot pr release-notes 42 --json
cucabot pr compliance 42 --json
```

### Repository management

```bash
cucabot repos list --json
cucabot repos enable [owner/repo | name | id] --json
cucabot repos disable [owner/repo | name | id] --json
cucabot enable [owner/repo]     # shorthand for repos enable (defaults to current git repo)
cucabot disable [owner/repo]    # shorthand for repos disable (defaults to current git repo)
cucabot repos reindex [owner/repo] --json
```

## 5. Recommended review-and-fix workflow

1. Run `cucabot status --json` to confirm authentication and whether the current repo is linked & indexed.
2. Run `cucabot review --agent --json` (or `--branch main` for a feature branch).
3. Parse `findings` (`severity`, `category`, `path`, `line`, `title`, `explanation`, `suggestion`) and `secrets`.
4. Report a concise summary grouped by severity (`critical`, `high`, `medium`, `low`).
5. When asked to fix findings, apply minimal targeted edits, run the project's tests/checks, and re-run `cucabot review --agent --json` to verify the verdict is `ready_to_merge`.

## Notes

- Per-repository configuration lives in `.cucabot.json` and the cucabot dashboard.
- Override the server URL for a single command with `--server <url>`.
