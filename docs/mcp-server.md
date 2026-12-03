# MCP server for AI coding agents

`cucabot` includes a built-in stdio Model Context Protocol (MCP) server (`cucabot mcp`) that
exposes code review, code-graph impact analysis, security scanning, change summaries, and codebase
Q&A directly as tools in AI coding agents such as Claude Code, Cursor, Codex, Windsurf,
Antigravity, and T3 Code.

## Prerequisites

1. **Install the CLI (standalone binary or Bun):**

   ```bash
   # Standalone native binary (macOS / Linux)
   curl -fsSL https://raw.githubusercontent.com/Quinntas/cucabot/main/scripts/install.sh | sh

   # Or install globally with Bun
   bun install -g github:Quinntas/cucabot
   ```

2. **Authenticate against your cucabot server:**

   ```bash
   cucabot login --server http://localhost:3091
   ```

   For headless environments or CI, set `CUCABOT_API_URL` and `CUCABOT_API_KEY` instead of logging
   in interactively.

## Client configuration

Launch `cucabot mcp` with the target git checkout as its working directory. The server reads local
diffs, file snapshots, and `git remote origin` from its process working directory; outside a git
checkout (or inside a different checkout), tools can still be listed and `cucabot_ask` can still
answer using server-side context, while calls that need local diffs or file snapshots will fail or
inspect the wrong checkout.

### JSON clients (Cursor, Claude Code, Windsurf)

Add `cucabot` to your MCP client JSON configuration (for example `~/.cursor/mcp.json`, Claude
Code, or Windsurf):

```json
{
  "mcpServers": {
    "cucabot": {
      "command": "cucabot",
      "args": ["mcp"]
    }
  }
}
```

### Codex CLI

Codex manages MCP servers via its CLI (or TOML config) rather than JSON:

```bash
codex mcp add cucabot -- cucabot mcp
```

### Targeting another deployment or passing credentials

`--server <url>` overrides only the destination URL and still sends your active token (from
`CUCABOT_API_KEY` or saved credentials). Use `--server` alone only when reaching the same
deployment through a different URL (for example a local tunnel or alias). When pointing at a
separate deployment, always supply a `CUCABOT_API_KEY` issued by that target deployment so you do
not send credentials to the wrong host:

```json
{
  "mcpServers": {
    "cucabot": {
      "command": "cucabot",
      "args": ["mcp"],
      "env": {
        "CUCABOT_API_URL": "https://cucabot.example.com",
        "CUCABOT_API_KEY": "cuca_..."
      }
    }
  }
}
```

## Exposed tools

| Tool | Purpose | Parameters |
| --- | --- | --- |
| `cucabot_review` | Run AI code review on local git changes using the server's code graph, team memory, and guidelines | `staged` (boolean), `branch` (string), `sensitivity` (`"low"` \| `"medium"` \| `"high"`), `repo` (`owner/name`) |
| `cucabot_graph` | Inspect code-graph impact, callers, definitions, and related tests for specific files or the current branch diff | `paths` (string[]), `branch` (string), `repo` (`owner/name`) |
| `cucabot_ask` | Ask a question about the repository or local changes using the code graph and team memory | `question` (string, required), `branch` (string), `staged` (boolean), `repo` (`owner/name`) |
| `cucabot_security` | Run secret scanning and SOC 2 / security compliance analysis on local changes | `staged` (boolean), `branch` (string), `repo` (`owner/name`) |
| `cucabot_summary` | Generate a concise PR-style change summary for local changes | `staged` (boolean), `branch` (string), `repo` (`owner/name`) |
| `cucabot_docs` | Read agent-friendly cucabot documentation offline (no auth required) | `topic` (`"overview"` \| `"all"` \| topic id), `format` (`"markdown"` \| `"json"`) |

## How it works

- **Transport:** Newline-delimited JSON-RPC 2.0 over `stdin`/`stdout` (MCP protocol version
  `2024-11-05`).
- **Authentication:** `CUCABOT_API_KEY` takes precedence over saved credentials in
  `$XDG_CONFIG_HOME/cucabot/credentials.json` (`~/.config/cucabot/credentials.json`). The server
  URL resolves in order: `--server`, `CUCABOT_API_URL`, saved `serverUrl`, then
  `http://localhost:3091`.
- **Repository resolution:** The optional `repo` (`owner/name`) parameter selects only the
  server-side repository (for guidelines, team memory, and code-graph context); local git
  operations still run in the MCP server's working directory. When `repo` is omitted, cucabot
  detects `owner/name` from `git remote origin` and falls back to the first linked installation.
  `cucabot_graph` requires the repository to be resolved on the server.
- **What each tool sends to the server:** Model execution, guidelines, team memory, and code-graph
  lookups all run server-side.
  - `cucabot_review`: local git diff, file snapshots of diff-changed files, and local `REVIEW.md`
    instruction files.
  - `cucabot_graph`: the full `paths` list (explicitly requested paths — including any Git-ignored
    paths — or diff-changed paths when omitted) plus file snapshots for those paths, which may
    include unchanged files when explicitly passed in `paths`; `git check-ignore` filters only the
    file snapshots, not the `paths` list.
  - `cucabot_ask`: your question, plus the local git diff and snapshots of diff-changed files when
    changes exist.
  - `cucabot_security` and `cucabot_summary`: local git diff and file snapshots of diff-changed
    files.
