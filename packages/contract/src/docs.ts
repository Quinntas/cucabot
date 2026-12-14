import { Predicate } from "effect";
import {
  BRAND,
  type BrandConfig,
  CLI_ENV_API_KEY,
  CLI_ENV_API_URL,
  CLI_VERSION,
  cliBinaryInstallCommands,
} from "./brand.ts";
import { defaultRepoConfig } from "./repoConfig.ts";

export const DOC_TOPIC_IDS = [
  "quickstart",
  "cli",
  "workflow",
  "mcp",
  "config",
  "guidelines",
  "pr",
  "ci",
  "skill",
] as const;

export type DocTopicId = (typeof DOC_TOPIC_IDS)[number];

export interface DocRenderOptions {
  readonly brand?: BrandConfig;
  readonly serverUrl?: string;
}

export interface DocTopic {
  readonly id: DocTopicId;
  readonly title: string;
  readonly summary: string;
  readonly markdown: string;
}

export interface CliCommandDoc {
  readonly name: string;
  readonly usage: string;
  readonly description: string;
  readonly jsonSupported: boolean;
  readonly authRequired: boolean;
  readonly exitCodes?: Readonly<Record<string, string>>;
}

export interface McpToolDoc {
  readonly name: string;
  readonly description: string;
  readonly authRequired: boolean;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface AgentDocsPayload {
  readonly version: string;
  readonly product: {
    readonly name: string;
    readonly displayName: string;
    readonly tagline: string;
    readonly githubRepo: string;
    readonly serverUrl: string;
  };
  readonly cliCommand: string;
  readonly install: {
    readonly unix: string;
    readonly windows: string;
    readonly bun: string;
    readonly skillInstaller: string;
  };
  readonly envVars: {
    readonly apiUrl: string;
    readonly apiKey: string;
  };
  readonly exitCodes: Readonly<Record<string, string>>;
  readonly commands: ReadonlyArray<CliCommandDoc>;
  readonly mcpTools: ReadonlyArray<McpToolDoc>;
  readonly links: {
    readonly llmsTxt: string;
    readonly llmsFullTxt: string;
    readonly skillMd: string;
    readonly docsMd: string;
    readonly docsJson: string;
  };
  readonly topics: ReadonlyArray<DocTopic>;
}

const TOPIC_ALIASES: Readonly<Record<string, DocTopicId>> = {
  install: "quickstart",
  installation: "quickstart",
  setup: "quickstart",
  start: "quickstart",
  commands: "cli",
  reference: "cli",
  agent: "workflow",
  "review-workflow": "workflow",
  "mcp-server": "mcp",
  tools: "mcp",
  "repo-config": "config",
  configuration: "config",
  ".cucabot.json": "config",
  "review.md": "guidelines",
  rules: "guidelines",
  "pr-commands": "pr",
  github: "pr",
  headless: "ci",
  tokens: "ci",
  "skill.md": "skill",
  "agent-skill": "skill",
};

const normalizeServerUrl = (url: string): string => url.trim().replace(/\/+$/, "");

const resolveOptions = (options?: DocRenderOptions) => {
  const brand = options?.brand ?? BRAND;
  const serverUrl = normalizeServerUrl(options?.serverUrl ?? brand.url);
  return { brand, serverUrl };
};

/** Canonical MCP tool schemas shared across `cucabot mcp` and all agent documentation surfaces. */
export const AGENT_MCP_TOOLS: ReadonlyArray<McpToolDoc> = [
  {
    name: "cucabot_review",
    description:
      "Run cucabot AI code review on local git changes using the server's code graph, team memory, and guidelines.",
    authRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        staged: { type: "boolean", description: "Review staged changes only" },
        branch: {
          type: "string",
          description: "Base branch to diff against (e.g. main)",
        },
        sensitivity: {
          type: "string",
          enum: ["low", "medium", "high"],
          description: "Optional review sensitivity override",
        },
        repo: { type: "string", description: "Optional owner/name repository override" },
      },
    },
  },
  {
    name: "cucabot_graph",
    description:
      "Inspect code-graph impact, callers, definitions, and related tests for given files or the current branch diff.",
    authRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Repository-relative file paths (defaults to current diff files)",
        },
        branch: { type: "string", description: "Base branch when paths are omitted" },
        repo: { type: "string", description: "Optional owner/name repository override" },
      },
    },
  },
  {
    name: "cucabot_ask",
    description:
      "Ask a question about the repository or local changes using cucabot's code graph and team memory.",
    authRequired: true,
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string", description: "Question to ask about the codebase or diff" },
        branch: { type: "string", description: "Optional base branch for diff context" },
        staged: { type: "boolean", description: "Include staged diff context" },
        repo: { type: "string", description: "Optional owner/name repository override" },
      },
    },
  },
  {
    name: "cucabot_security",
    description: "Run secret scanning and SOC 2 / security compliance analysis on local changes.",
    authRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        staged: { type: "boolean", description: "Scan staged changes only" },
        branch: { type: "string", description: "Base branch to diff against" },
        repo: { type: "string", description: "Optional owner/name repository override" },
      },
    },
  },
  {
    name: "cucabot_summary",
    description: "Generate a concise PR-style change summary for local changes.",
    authRequired: true,
    inputSchema: {
      type: "object",
      properties: {
        staged: { type: "boolean", description: "Summarize staged changes only" },
        branch: { type: "string", description: "Base branch to diff against" },
        repo: { type: "string", description: "Optional owner/name repository override" },
      },
    },
  },
  {
    name: "cucabot_docs",
    description:
      "Read agent-friendly cucabot documentation offline (quickstart, CLI commands, workflow, MCP setup, .cucabot.json config, REVIEW.md guidelines, PR commands, CI, or SKILL.md).",
    authRequired: false,
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          enum: ["overview", "all", ...DOC_TOPIC_IDS],
          description:
            "Documentation topic to read (defaults to concise overview with topic index)",
        },
        format: {
          type: "string",
          enum: ["markdown", "json"],
          description: "Output format (defaults to markdown)",
        },
      },
    },
  },
];

/** Canonical structured CLI command documentation. */
export const buildCliCommandDocs = (options?: DocRenderOptions): ReadonlyArray<CliCommandDoc> => {
  const { brand } = resolveOptions(options);
  const cmd = brand.cliCommand;
  return [
    {
      name: "login",
      usage: `${cmd} login [--server <url>] [--no-browser]`,
      description: "Sign in once via browser and persist a 90-day personal CLI token.",
      jsonSupported: false,
      authRequired: false,
    },
    {
      name: "logout",
      usage: `${cmd} logout`,
      description: "Remove stored local credentials.",
      jsonSupported: false,
      authRequired: false,
    },
    {
      name: "status",
      usage: `${cmd} status [--server <url>] [--json]`,
      description: "Show authentication state, linked installations, detected repo, and plan.",
      jsonSupported: true,
      authRequired: false,
      exitCodes: { "0": "Authenticated", "1": "Not authenticated" },
    },
    {
      name: "docs",
      usage: `${cmd} docs [topic | --list | --full] [--server <url>] [--json]`,
      description: "Print agent-friendly documentation offline in Markdown or JSON.",
      jsonSupported: true,
      authRequired: false,
    },
    {
      name: "review",
      usage: `${cmd} review [--staged | --branch <ref> | --file <patch>] [--agent] [--sensitivity low|medium|high] [--repo <owner/name>] [--json]`,
      description:
        "Review local changes on the server using code graph, guidelines, and team memory.",
      jsonSupported: true,
      authRequired: true,
      exitCodes: {
        "0": "verdict === 'ready_to_merge' (or empty diff)",
        "2": "verdict === 'needs_changes'",
      },
    },
    {
      name: "summary",
      usage: `${cmd} summary [--staged | --branch <ref> | --file <patch>] [--repo <owner/name>] [--json]`,
      description: "Generate a PR-style walkthrough summary for local changes.",
      jsonSupported: true,
      authRequired: true,
    },
    {
      name: "security",
      usage: `${cmd} security [--staged | --branch <ref> | --file <patch>] [--repo <owner/name>] [--json]`,
      description: "Run deterministic secret detection and SOC 2 / security compliance analysis.",
      jsonSupported: true,
      authRequired: true,
      exitCodes: {
        "0": "No secrets or compliance findings",
        "2": "One or more secrets or compliance findings reported",
      },
    },
    {
      name: "ask",
      usage: `${cmd} ask "<question>" [--staged | --branch <ref>] [--repo <owner/name>] [--json]`,
      description: "Ask about the codebase or local diff using code graph and team memory.",
      jsonSupported: true,
      authRequired: true,
    },
    {
      name: "graph",
      usage: `${cmd} graph [files...] [--branch <ref>] [--repo <owner/name>] [--json]`,
      description: "Inspect callers, definitions, and related tests from the indexed code graph.",
      jsonSupported: true,
      authRequired: true,
    },
    {
      name: "pr",
      usage: `${cmd} pr <review|summary|release-notes|compliance|prompt> <number> [--full] [--repo <owner/name>] [--json]`,
      description:
        'Trigger a server-side job on an open GitHub pull request. `pr prompt <number>` prints one prompt that hands every open finding to a coding agent: `claude "$(cucabot pr prompt 42)"`.',
      jsonSupported: true,
      authRequired: true,
    },
    {
      name: "repos",
      usage: `${cmd} repos [list|enable|disable|reindex] [owner/repo | name | id] [--json]`,
      description: "List, enable, disable, or re-index synced repositories.",
      jsonSupported: true,
      authRequired: true,
    },
    {
      name: "enable",
      usage: `${cmd} enable [owner/repo | name | id] [--json]`,
      description: "Shorthand for `repos enable` (defaults to the current git repo).",
      jsonSupported: true,
      authRequired: true,
    },
    {
      name: "disable",
      usage: `${cmd} disable [owner/repo | name | id] [--json]`,
      description: "Shorthand for `repos disable` (defaults to the current git repo).",
      jsonSupported: true,
      authRequired: true,
    },
    {
      name: "setup",
      usage: `${cmd} setup ci [--label <name>] [--ttl <days>] [--json]`,
      description: "Mint a headless CI token for non-interactive environments.",
      jsonSupported: true,
      authRequired: true,
    },
    {
      name: "mcp",
      usage: `${cmd} mcp [--server <url>]`,
      description: "Start the newline-delimited JSON-RPC 2.0 MCP server over stdin/stdout.",
      jsonSupported: false,
      authRequired: false,
    },
  ];
};

/** Renders the canonical Agent Skill (`SKILL.md` with YAML frontmatter). */
export const renderSkillMarkdown = (options?: DocRenderOptions): string => {
  const { brand, serverUrl } = resolveOptions(options);
  const cmd = brand.cliCommand;
  const install = cliBinaryInstallCommands(brand);

  return `---
name: ${brand.name}
description: Run ${brand.displayName} AI code reviews, security/compliance scans, code-graph impact analysis, PR summaries, and codebase Q&A on local diffs or remote PRs via the ${brand.displayName} CLI. Use when the user asks to review local changes, scan for security or secrets, inspect blast radius, ask about the repository, or trigger PR actions.
---

# ${brand.displayName} CLI Skill

${brand.tagline}

The \`${cmd}\` CLI is a thin client: it collects only the local git diff and changed file snapshots and sends them to your ${brand.displayName} server, where models, repo guidelines, memory, and the code graph execute.

## 1. Ensure the CLI is installed

Check if \`${cmd}\` is available on \`PATH\`:

\`\`\`bash
${cmd} --version
\`\`\`

If not installed, install the standalone binary (recommended — no runtime dependencies):

\`\`\`bash
# macOS / Linux
${install.unix}
export PATH="$HOME/.local/bin:$PATH"

# Windows (PowerShell)
${install.windows}
\`\`\`

Or install with Bun:

\`\`\`bash
${install.bun}
\`\`\`

Or run the bundled skill installer script from this skill directory:

\`\`\`bash
bun scripts/install.ts
\`\`\`

## 2. Pull up-to-date docs anytime

The CLI bundles full agent-friendly documentation offline:

\`\`\`bash
${cmd} docs                 # concise overview + topic index
${cmd} docs --list --json   # list topics as JSON
${cmd} docs cli             # full CLI command reference
${cmd} docs mcp             # MCP server setup & tool schemas
${cmd} docs config          # ${brand.repoConfigFile} reference
${cmd} docs --full          # complete single-file Markdown docs
\`\`\`

When online without the CLI installed, fetch:
- \`${serverUrl}/llms.txt\` (concise index)
- \`${serverUrl}/llms-full.txt\` (complete Markdown docs)
- \`${serverUrl}/skill.md\` (this skill file)
- \`${serverUrl}/docs.json\` (structured JSON reference)

## 3. Ensure the user is authenticated

Check authentication status:

\`\`\`bash
${cmd} status --json
\`\`\`

If exit code is non-zero (\`"authenticated": false\`):

- Interactive (browser-once login, persists a 90-day personal token):
  \`\`\`bash
  ${cmd} login --server ${serverUrl}
  \`\`\`
- Headless / CI (environment variables):
  \`\`\`bash
  export ${CLI_ENV_API_URL}="${serverUrl}"
  export ${CLI_ENV_API_KEY}="${brand.tokenPrefix}..."
  \`\`\`

Never ask the user to paste secrets into chat; direct them to run \`${cmd} login\` in their terminal or generate a CI token via \`${cmd} setup ci\`.

## 4. Core commands

Always pass \`--json\` when you intend to parse results programmatically. All diff commands auto-detect \`owner/repo\` from \`git remote origin\` (override with \`--repo owner/name\`).

### Local code review

\`\`\`bash
# Uncommitted changes (working tree + staged)
${cmd} review --agent --json

# Staged changes only
${cmd} review --staged --agent --json

# Branch diff vs base branch (e.g. main)
${cmd} review --branch main --agent --json

# Unified diff / patch file
${cmd} review --file changes.patch --agent --json
\`\`\`

Exit codes: \`0\` when \`verdict === "ready_to_merge"\`, \`2\` when \`verdict === "needs_changes"\`.

### Security & compliance scan

Runs secret detection plus server-side security/compliance review:

\`\`\`bash
${cmd} security --branch main --json
\`\`\`

Exit code \`2\` if secrets or findings are reported. When the diff is empty, \`security\` prints a plain-text \`No changes to scan (...)\` line and exits \`0\` (even with \`--json\`).

### Change summary

\`\`\`bash
${cmd} summary --branch main --json
\`\`\`

When the diff is empty, \`summary\` prints a plain-text \`No changes to summarize (...)\` line and exits \`0\` (even with \`--json\`).

### Code-graph impact / blast radius

Inspect callers, callees, and symbol impact from the server's indexed code graph:

\`\`\`bash
${cmd} graph src/path/to/file.ts --json
# Or auto-detect changed files from current diff:
${cmd} graph --branch main --json
\`\`\`

### Ask the codebase

Answer architecture or change questions using server-side code graph, guidelines, and repo memory:

\`\`\`bash
${cmd} ask "What could break if I change token verification?" --branch main --json
\`\`\`

### Remote PR actions

Trigger server-side jobs on an open GitHub pull request:

\`\`\`bash
${cmd} pr review 42 --json
${cmd} pr review 42 --full --json
${cmd} pr summary 42 --json
${cmd} pr release-notes 42 --json
${cmd} pr compliance 42 --json
\`\`\`

### Repository management

\`\`\`bash
${cmd} repos list --json
${cmd} repos enable [owner/repo | name | id] --json
${cmd} repos disable [owner/repo | name | id] --json
${cmd} enable [owner/repo]     # shorthand for repos enable (defaults to current git repo)
${cmd} disable [owner/repo]    # shorthand for repos disable (defaults to current git repo)
${cmd} repos reindex [owner/repo] --json
\`\`\`

## 5. Recommended review-and-fix workflow

1. Run \`${cmd} status --json\` to confirm authentication and whether the current repo is linked & indexed.
2. Run \`${cmd} review --agent --json\` (or \`--branch main\` for a feature branch).
3. Parse \`findings\` (\`severity\`, \`category\`, \`path\`, \`line\`, \`title\`, \`explanation\`, \`suggestion\`) and \`secrets\`.
4. Report a concise summary grouped by severity (\`critical\`, \`high\`, \`medium\`, \`low\`).
5. When asked to fix findings, apply minimal targeted edits, run the project's tests/checks, and re-run \`${cmd} review --agent --json\` to verify the verdict is \`ready_to_merge\`.

## Notes

- Per-repository configuration lives in \`${brand.repoConfigFile}\` and the ${brand.displayName} dashboard.
- Override the server URL for a single command with \`--server <url>\`.
`;
};

const escapeTableCell = (text: string): string => text.replaceAll("|", "\\|");

/** Builds every documentation topic for the given brand and server URL. */
export const buildDocTopics = (options?: DocRenderOptions): ReadonlyArray<DocTopic> => {
  const { brand, serverUrl } = resolveOptions(options);
  const cmd = brand.cliCommand;
  const install = cliBinaryInstallCommands(brand);
  const commands = buildCliCommandDocs(options);
  const repoConfigExample = JSON.stringify(defaultRepoConfig, null, 2);

  const commandRows = commands
    .map(
      (item) =>
        `| \`${escapeTableCell(item.usage)}\` | ${escapeTableCell(item.description)} | ${item.jsonSupported ? "Yes" : "No"} |`,
    )
    .join("\n");

  const mcpToolRows = AGENT_MCP_TOOLS.map((tool) => {
    const rawProps = tool.inputSchema["properties"];
    const props = Predicate.isObject(rawProps) ? Object.keys(rawProps) : [];
    const params = props.length === 0 ? "none" : props.map((p) => `\`${p}\``).join(", ");
    return `| \`${tool.name}\` | ${escapeTableCell(tool.description)} | ${params} | ${tool.authRequired ? "Yes" : "No"} |`;
  }).join("\n");

  return [
    {
      id: "quickstart",
      title: "Quickstart & Installation",
      summary: "Install the standalone binary or Bun CLI, sign in once, and verify status.",
      markdown: [
        `# Quickstart & Installation`,
        "",
        `## Install the standalone binary (recommended)`,
        "",
        "No Bun or Node runtime is required at runtime:",
        "",
        "```bash",
        `# macOS / Linux`,
        install.unix,
        'export PATH="$HOME/.local/bin:$PATH"',
        "",
        `# Windows (PowerShell)`,
        install.windows,
        "```",
        "",
        "## Install globally with Bun",
        "",
        "```bash",
        install.bun,
        "```",
        "",
        "## Authenticate",
        "",
        "```bash",
        `# Browser-once login (stores a 90-day personal token)`,
        `${cmd} login --server ${serverUrl}`,
        "",
        `# Verify authentication, detected repository, and plan`,
        `${cmd} status --json`,
        "```",
        "",
        `Credentials are stored at \`$XDG_CONFIG_HOME/${brand.configDirName}/credentials.json\` (\`~/.config/${brand.configDirName}/credentials.json\`).`,
      ].join("\n"),
    },
    {
      id: "cli",
      title: "CLI Command Reference",
      summary: "All subcommands, flags, JSON outputs, exit codes, and environment overrides.",
      markdown: [
        `# ${brand.displayName} CLI Reference`,
        "",
        `Pass \`--json\` on supported commands for machine-readable output. Diff commands auto-detect \`owner/repo\` from \`git remote origin\` (override with \`--repo owner/name\`).`,
        "",
        "| Usage | Purpose | `--json` |",
        "| --- | --- | --- |",
        commandRows,
        "",
        "## Exit codes",
        "",
        '- `0` — Success (and `verdict === "ready_to_merge"` for `review`, or no findings for `security`).',
        "- `1` — Error or not authenticated (`status`).",
        "- `2` — Actionable findings (`review` returned `needs_changes`, or `security` found secrets/compliance issues).",
        "",
        'Note: when the local diff is empty, `review --json` prints valid JSON (`verdict: "ready_to_merge"`), whereas `summary` and `security` print a plain-text `No changes to ...` message with exit code `0` even with `--json`.',
        "",
        "## Environment overrides",
        "",
        `- \`${CLI_ENV_API_URL}\` — Server base URL (default: saved login or \`${serverUrl}\`).`,
        `- \`${CLI_ENV_API_KEY}\` — Personal or CI token (\`${brand.tokenPrefix}...\`); takes precedence over saved credentials.`,
      ].join("\n"),
    },
    {
      id: "workflow",
      title: "Agent Review-and-Fix Workflow",
      summary: "Recommended autonomous loop for coding agents reviewing and fixing local changes.",
      markdown: [
        "# Recommended Agent Review-and-Fix Workflow",
        "",
        `1. Check auth and repository indexing: \`${cmd} status --json\``,
        `2. Run a local review: \`${cmd} review --agent --json\` (or \`${cmd} review --branch main --agent --json\` on a feature branch).`,
        "3. Inspect `verdict`, `findings` (`severity`, `category`, `path`, `line`, `endLine`, `blocker`, `title`, `explanation`, `impact`, `suggestion`), and `secrets`.",
        `4. Optional: inspect blast radius before refactoring with \`${cmd} graph --branch main --json\`.`,
        '5. Apply minimal targeted edits, run the repository\'s tests/checks, and re-run review until `verdict === "ready_to_merge"` (exit code `0`).',
        "",
        "## Safety rules for agents",
        "",
        `- Never ask the user to paste \`${CLI_ENV_API_KEY}\` into chat. Direct them to run \`${cmd} login --server ${serverUrl}\` or \`${cmd} setup ci\`.`,
        `- Prefer \`--json\` whenever parsing CLI output programmatically.`,
        `- Treat exit code \`2\` on \`review\` and \`security\` as structured findings rather than a command crash.`,
      ].join("\n"),
    },
    {
      id: "mcp",
      title: "MCP Server",
      summary:
        "Configure `cucabot mcp` over stdio for Claude Code, Cursor, Codex, and other agents.",
      markdown: [
        "# MCP Server for AI Coding Agents",
        "",
        `\`${cmd} mcp\` runs a newline-delimited JSON-RPC 2.0 Model Context Protocol server over \`stdin\`/\`stdout\` (protocol \`2024-11-05\`). Launch it with the target git repository as its working directory.`,
        "",
        "## JSON clients (Cursor, Claude Code, Windsurf)",
        "",
        "```json",
        JSON.stringify(
          {
            mcpServers: {
              [cmd]: {
                command: cmd,
                args: ["mcp"],
              },
            },
          },
          null,
          2,
        ),
        "```",
        "",
        "## Codex CLI",
        "",
        "```bash",
        `codex mcp add ${cmd} -- ${cmd} mcp`,
        "```",
        "",
        "## Exposed tools",
        "",
        "| Tool | Purpose | Parameters | Auth required |",
        "| --- | --- | --- | --- |",
        mcpToolRows,
        "",
        "## Auth & server targeting",
        "",
        `- Reuses saved CLI credentials or \`${CLI_ENV_API_KEY}\` + \`${CLI_ENV_API_URL}\`.`,
        `- When targeting a separate deployment, always pass both \`${CLI_ENV_API_URL}\` and a matching \`${CLI_ENV_API_KEY}\` in the MCP server's \`env\`.`,
      ].join("\n"),
    },
    {
      id: "config",
      title: `Repository Config (${brand.repoConfigFile})`,
      summary: `Schema, precedence, and defaults for \`${brand.repoConfigFile}\`.`,
      markdown: [
        `# Repository Configuration (\`${brand.repoConfigFile}\`)`,
        "",
        `Precedence: defaults ← organization settings ← per-repository dashboard settings ← \`${brand.repoConfigFile}\`.`,
        "",
        `**Security:** \`${brand.repoConfigFile}\` is always read from the repository's **base branch** on PR reviews (never from untrusted PR head branches).`,
        "",
        "## Full defaults",
        "",
        "```json",
        repoConfigExample,
        "```",
      ].join("\n"),
    },
    {
      id: "guidelines",
      title: "In-Repository Guidelines (REVIEW.md)",
      summary: "Directory-scoped REVIEW.md rules, pattern instructions, and shared rules repos.",
      markdown: [
        "# In-Repository Guidelines (`REVIEW.md`)",
        "",
        "- Commit `REVIEW.md` files in the repo root or subdirectories they apply to.",
        "- Deeper `REVIEW.md` files take precedence for files beneath them.",
        "- On GitHub PR reviews, `REVIEW.md` is read from the base branch only to prevent prompt injection.",
        `- On local CLI reviews (\`${cmd} review\`), the CLI automatically attaches local \`REVIEW.md\` files along the ancestor path of changed files.`,
        `- Configure extra files or glob-scoped instructions in \`${brand.repoConfigFile}\` under \`guidelines.files\`, \`guidelines.autoDetect\`, and \`guidelines.patterns\`.`,
      ].join("\n"),
    },
    {
      id: "pr",
      title: "GitHub PR Commands",
      summary: `In-thread \`@${brand.botAlias}\` commands and automatic thread follow-ups.`,
      markdown: [
        "# GitHub Pull Request Commands",
        "",
        "| Command | Effect |",
        "| --- | --- |",
        `| \`@${brand.botAlias} review\` | Review changes since the last review |`,
        `| \`@${brand.botAlias} full review\` | Re-review the entire pull request |`,
        `| \`@${brand.botAlias} summary\` | Regenerate the sticky PR summary |`,
        `| \`@${brand.botAlias} release notes\` | Generate features, improvements, fixes, and breaking notes |`,
        `| \`@${brand.botAlias} compliance\` | Run a security / SOC 2 compliance diff scan |`,
        `| \`@${brand.botAlias} remember <rule>\` | Teach a repository rule (write access required) |`,
        `| \`@${brand.botAlias} fix this\` | Commit a minimal fix to the PR branch (reply in a review thread) |`,
        `| \`@${brand.botAlias} <question>\` | Answer using the thread, diff, code graph, and team memory |`,
        `| \`@${brand.botAlias} help\` | List available commands |`,
        "",
        `When \`reviews.replyToThreads\` is enabled, replying directly to any ${brand.displayName} review comment automatically posts a follow-up answer without needing \`@${brand.botAlias}\`.`,
      ].join("\n"),
    },
    {
      id: "ci",
      title: "CI & Headless Usage",
      summary: "Mint headless CI tokens and run automated reviews/security checks in pipelines.",
      markdown: [
        "# CI & Headless Usage",
        "",
        "## 1. Mint a CI token",
        "",
        "```bash",
        `${cmd} setup ci --label "GitHub Actions" --ttl 180`,
        "```",
        "",
        "## 2. Configure CI environment variables",
        "",
        "```bash",
        `export ${CLI_ENV_API_URL}="${serverUrl}"`,
        `export ${CLI_ENV_API_KEY}="${brand.tokenPrefix}..."`,
        "```",
        "",
        "## 3. Run in CI",
        "",
        "```bash",
        install.unix,
        'export PATH="$HOME/.local/bin:$PATH"',
        `${cmd} review --branch origin/main --agent --json`,
        `${cmd} security --branch origin/main --json`,
        "```",
      ].join("\n"),
    },
    {
      id: "skill",
      title: "Agent Skill (SKILL.md)",
      summary:
        "Complete Agent Skill file with YAML frontmatter for Claude Code, Cursor, Codex, and more.",
      markdown: renderSkillMarkdown(options).trimEnd(),
    },
  ];
};

/** Resolves a topic name or alias to its canonical `DocTopic`, or `undefined` if unknown. */
export const getDocTopic = (topicId: string, options?: DocRenderOptions): DocTopic | undefined => {
  const normalized = topicId.trim().toLowerCase();
  if (normalized === "") {
    return undefined;
  }
  const canonical = TOPIC_ALIASES[normalized] ?? normalized;
  return buildDocTopics(options).find((topic) => topic.id === canonical);
};

/** Renders the concise `llms.txt` index (standard llmstxt.org format). */
export const renderLlmsTxt = (options?: DocRenderOptions): string => {
  const { brand, serverUrl } = resolveOptions(options);
  const cmd = brand.cliCommand;
  const install = cliBinaryInstallCommands(brand);
  const topics = buildDocTopics(options);

  const topicLines = topics.map(
    (topic) =>
      `- [${topic.title}](${serverUrl}/docs/${topic.id}.md) (\`${cmd} docs ${topic.id}\`): ${topic.summary}`,
  );

  return [
    `# ${brand.displayName}`,
    "",
    `> ${brand.tagline} Thin CLI, native MCP server (\`${cmd} mcp\`), tree-sitter code graph, durable team memory, and PR review agents.`,
    "",
    "## Quick Start",
    "",
    `- Install binary (macOS/Linux): \`${install.unix}\``,
    `- Install binary (Windows PowerShell): \`${install.windows}\``,
    `- Install with Bun: \`${install.bun}\``,
    `- Sign in: \`${cmd} login --server ${serverUrl}\``,
    `- Local review (JSON): \`${cmd} review --agent --json\``,
    `- Start MCP server: \`${cmd} mcp\``,
    `- Read docs offline from CLI: \`${cmd} docs [topic | --list | --full] [--json]\``,
    "",
    "## Full Documentation Bundles",
    "",
    `- [Complete documentation (single Markdown file)](${serverUrl}/llms-full.txt): All ${brand.displayName} docs concatenated for single-fetch ingestion (\`${cmd} docs --full\`).`,
    `- [Agent Skill (SKILL.md)](${serverUrl}/skill.md): Drop-in skill file with frontmatter (\`${cmd} docs skill\`).`,
    `- [Structured JSON reference](${serverUrl}/docs.json): Machine-readable commands, flags, exit codes, MCP tool schemas, and topics (\`${cmd} docs --json\`).`,
    "",
    "## Topics",
    "",
    ...topicLines,
    "",
  ].join("\n");
};

/** Renders the complete single-file Markdown documentation (`llms-full.txt` / `cucabot docs --full`). */
export const renderLlmsFullTxt = (options?: DocRenderOptions): string => {
  const { brand, serverUrl } = resolveOptions(options);
  const topics = buildDocTopics(options).filter((topic) => topic.id !== "skill");
  const header = [
    `# ${brand.displayName} — Complete Agent Documentation`,
    "",
    `> ${brand.tagline}`,
    `> Server: ${serverUrl} · CLI version: ${CLI_VERSION} · Repository: https://github.com/${brand.githubRepo}`,
    "",
    "---",
  ].join("\n");

  const body = topics.map((topic) => topic.markdown).join("\n\n---\n\n");
  return `${header}\n\n${body}\n`;
};

/** Renders the default concise CLI `docs` overview optimized for AI agents. */
export const renderCliDocsOverview = (options?: DocRenderOptions): string => {
  const { brand, serverUrl } = resolveOptions(options);
  const cmd = brand.cliCommand;
  const topics = buildDocTopics(options);
  const topicRows = topics.map((topic) => `| \`${topic.id}\` | ${topic.summary} |`).join("\n");

  return [
    `# ${brand.displayName} Agent Documentation (v${CLI_VERSION})`,
    "",
    `> ${brand.tagline}`,
    "",
    "## Fast Path for Agents",
    "",
    "```bash",
    `${cmd} status --json                      # verify auth, repo, and indexing`,
    `${cmd} review --agent --json              # review uncommitted changes (exit 0=ok, 2=needs_changes)`,
    `${cmd} review --branch main --agent --json # review branch diff vs main`,
    `${cmd} security --branch main --json      # secret + SOC 2 compliance scan (exit 2=findings)`,
    `${cmd} graph --branch main --json         # code-graph blast radius`,
    `${cmd} ask "question" --json              # codebase Q&A with graph & team memory`,
    `${cmd} mcp                                # start stdio MCP server`,
    "```",
    "",
    "## Pull Specific Topics",
    "",
    `Run \`${cmd} docs <topic>\` (add \`--json\` for structured output) or \`${cmd} docs --full\` for everything:`,
    "",
    "| Topic | Covers |",
    "| --- | --- |",
    topicRows,
    "",
    "## Online Agent Endpoints (No Auth Required)",
    "",
    `- \`${serverUrl}/llms.txt\` — concise index`,
    `- \`${serverUrl}/llms-full.txt\` — complete single-file Markdown`,
    `- \`${serverUrl}/skill.md\` — Agent Skill (\`${cmd} docs skill\`)`,
    `- \`${serverUrl}/docs.json\` — structured JSON schema (\`${cmd} docs --json\`)`,
  ].join("\n");
};

/** Builds the structured machine-readable JSON documentation payload. */
export const buildAgentDocsJson = (options?: DocRenderOptions): AgentDocsPayload => {
  const { brand, serverUrl } = resolveOptions(options);
  const install = cliBinaryInstallCommands(brand);
  return {
    version: CLI_VERSION,
    product: {
      name: brand.name,
      displayName: brand.displayName,
      tagline: brand.tagline,
      githubRepo: brand.githubRepo,
      serverUrl,
    },
    cliCommand: brand.cliCommand,
    install: {
      ...install,
      skillInstaller: `bun skills/${brand.name}/scripts/install.ts`,
    },
    envVars: {
      apiUrl: CLI_ENV_API_URL,
      apiKey: CLI_ENV_API_KEY,
    },
    exitCodes: {
      "0": "Success (or ready_to_merge / no findings)",
      "1": "Runtime error or unauthenticated (status)",
      "2": "Actionable findings reported (review needs_changes or security findings)",
    },
    commands: buildCliCommandDocs(options),
    mcpTools: AGENT_MCP_TOOLS,
    links: {
      llmsTxt: `${serverUrl}/llms.txt`,
      llmsFullTxt: `${serverUrl}/llms-full.txt`,
      skillMd: `${serverUrl}/skill.md`,
      docsMd: `${serverUrl}/docs.md`,
      docsJson: `${serverUrl}/docs.json`,
    },
    topics: buildDocTopics(options),
  };
};

export interface AgentDocsHttpPayload {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
}

const DOC_CACHE_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "public, max-age=300",
  "x-content-type-options": "nosniff",
};

/**
 * Pure: resolves public agent-docs paths (`/llms.txt`, `/llms-full.txt`, `/skill.md`,
 * `/docs.md`, `/docs.json`, `/docs/<topic>.md`, `/docs/<topic>.json`) to an HTTP payload,
 * or `undefined` when the path is not an agent-docs route.
 */
export const resolveAgentDocsPath = (
  pathname: string,
  options?: DocRenderOptions,
): AgentDocsHttpPayload | undefined => {
  const lower = pathname.toLowerCase();
  if (lower === "/llms.txt") {
    return {
      status: 200,
      contentType: "text/plain; charset=utf-8",
      body: renderLlmsTxt(options),
    };
  }
  if (lower === "/llms-full.txt" || lower === "/docs.md") {
    return {
      status: 200,
      contentType: "text/markdown; charset=utf-8",
      body: renderLlmsFullTxt(options),
    };
  }
  if (lower === "/skill.md") {
    return {
      status: 200,
      contentType: "text/markdown; charset=utf-8",
      body: renderSkillMarkdown(options),
    };
  }
  if (lower === "/docs.json") {
    return {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: `${JSON.stringify(buildAgentDocsJson(options), null, 2)}\n`,
    };
  }
  const topicMatch = /^\/docs\/([a-z0-9._-]+)\.(md|json)$/i.exec(pathname);
  if (topicMatch !== null) {
    const rawId = topicMatch[1] ?? "";
    const ext = (topicMatch[2] ?? "md").toLowerCase();
    const topic = getDocTopic(rawId, options);
    if (topic === undefined) {
      return {
        status: 404,
        contentType:
          ext === "json" ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
        body:
          ext === "json"
            ? `${JSON.stringify({ error: `Unknown docs topic "${rawId}"`, topics: DOC_TOPIC_IDS })}\n`
            : `Unknown docs topic "${rawId}". Available topics: ${DOC_TOPIC_IDS.join(", ")}\n`,
      };
    }
    return ext === "json"
      ? {
          status: 200,
          contentType: "application/json; charset=utf-8",
          body: `${JSON.stringify(topic, null, 2)}\n`,
        }
      : {
          status: 200,
          contentType: "text/markdown; charset=utf-8",
          body: `${topic.markdown}\n`,
        };
  }
  return undefined;
};

const deriveRequestOrigin = (request: Request): string => {
  const url = new URL(request.url);
  const rawProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const protocol = rawProto === "https" || rawProto === "http" ? `${rawProto}:` : url.protocol;
  const rawHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host =
    rawHost !== undefined && rawHost !== "" && !/[\s/@\\]/.test(rawHost) ? rawHost : url.host;
  return `${protocol}//${host}`;
};

/** Returns a Web `Response` for public agent-docs GET/HEAD requests, or `undefined` if unmatched. */
export const matchAgentDocsResponse = (
  request: Request,
  options?: DocRenderOptions,
): Response | undefined => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return undefined;
  }
  const url = new URL(request.url);
  const payload = resolveAgentDocsPath(url.pathname, {
    ...options,
    serverUrl: options?.serverUrl ?? deriveRequestOrigin(request),
  });
  if (payload === undefined) {
    return undefined;
  }
  return new Response(request.method === "HEAD" ? null : payload.body, {
    status: payload.status,
    headers: {
      ...DOC_CACHE_HEADERS,
      "content-type": payload.contentType,
    },
  });
};
