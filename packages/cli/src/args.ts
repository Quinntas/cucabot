import {
  BRAND,
  CLI_ENV_API_KEY,
  CLI_ENV_API_URL,
  type CliPrAction,
  type Sensitivity,
} from "@cucabot/contract";

export interface ParsedCli {
  readonly command: string;
  readonly positionals: ReadonlyArray<string>;
  readonly flags: Readonly<Record<string, string | boolean>>;
}

const VALUE_FLAGS = new Set([
  "server",
  "branch",
  "base",
  "file",
  "sensitivity",
  "label",
  "ttl",
  "title",
  "repo",
  "installation",
]);

/** Pure: parses argv into `{ command, positionals, flags }`. */
export const parseArgs = (argv: ReadonlyArray<string>): ParsedCli => {
  const positionals: Array<string> = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const name = token.slice(2);
        const next = argv[i + 1];
        if (VALUE_FLAGS.has(name) && next !== undefined && !next.startsWith("-")) {
          flags[name] = next;
          i += 1;
        } else {
          flags[name] = true;
        }
      }
    } else if (token === "-h") {
      flags["help"] = true;
    } else if (token === "-v") {
      flags["version"] = true;
    } else {
      positionals.push(token);
    }
  }
  const [command = "help", ...rest] = positionals;
  return { command, positionals: rest, flags };
};

export const stringFlag = (
  parsed: ParsedCli,
  ...names: ReadonlyArray<string>
): string | undefined => {
  for (const name of names) {
    const value = parsed.flags[name];
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return undefined;
};

export const boolFlag = (parsed: ParsedCli, name: string): boolean => parsed.flags[name] === true;

export const parseSensitivity = (value: string | undefined): Sensitivity | undefined =>
  value === "low" || value === "medium" || value === "high" ? value : undefined;

export const parsePrAction = (value: string | undefined): CliPrAction | undefined =>
  value === "review" || value === "summary" || value === "release-notes" || value === "compliance"
    ? value
    : undefined;

export const cliHelpText = (): string => {
  const cmd = BRAND.cliCommand;
  return [
    `${BRAND.displayName} CLI — ${BRAND.tagline}`,
    "",
    "Usage:",
    `  ${cmd} <command> [options]`,
    "",
    "Auth:",
    `  ${cmd} login [--server <url>] [--no-browser]   Sign in once via browser (90-day token)`,
    `  ${cmd} logout                                  Remove saved credentials`,
    `  ${cmd} status [--json]                         Show auth state and detected repository`,
    `  ${cmd} setup ci [--label <name>] [--ttl <d>]   Mint a headless CI token`,
    "",
    "Local repository (executed on server):",
    `  ${cmd} review [--staged | --branch <ref> | --file <patch>] [--agent] [--sensitivity low|medium|high] [--json]`,
    `  ${cmd} summary [--staged | --branch <ref> | --file <patch>] [--json]`,
    `  ${cmd} security [--staged | --branch <ref> | --file <patch>] [--json]`,
    `  ${cmd} ask "<question>" [--staged | --branch <ref>] [--json]`,
    `  ${cmd} graph [files...] [--branch <ref>] [--json]`,
    "",
    "Documentation & agents (works offline):",
    `  ${cmd} docs [topic | --list | --full] [--json] Print agent-friendly docs (Markdown or JSON)`,
    `  ${cmd} mcp                                     Start stdio MCP server for AI coding tools`,
    "",
    "Remote GitHub PRs & repositories:",
    `  ${cmd} pr <review|summary|release-notes|compliance> <number> [--full] [--json]`,
    `  ${cmd} pr prompt <number> [--json]              Print one prompt that fixes every open finding`,
    `  ${cmd} repos [list|enable|disable|reindex] [owner/repo | name | id] [--json]`,
    `  ${cmd} enable [owner/repo | name | id] [--json]`,
    `  ${cmd} disable [owner/repo | name | id] [--json]`,
    "",
    "Environment overrides:",
    `  ${CLI_ENV_API_URL}   Server base URL (e.g. https://${BRAND.name}.example.com)`,
    `  ${CLI_ENV_API_KEY}   Personal or CI token (${BRAND.tokenPrefix}...)`,
  ].join("\n");
};
