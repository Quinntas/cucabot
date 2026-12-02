import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRAND,
  CLI_ENV_API_KEY,
  CLI_ENV_API_URL,
  cliInstallCommand,
} from "../packages/contract/src/brand.ts";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, "..");

const writeTextIfChanged = (filePath: string, content: string): boolean => {
  mkdirSync(dirname(filePath), { recursive: true });
  const normalized = content.endsWith("\n") ? content : `${content}\n`;
  if (existsSync(filePath) && readFileSync(filePath, "utf8") === normalized) {
    return false;
  }
  writeFileSync(filePath, normalized, "utf8");
  return true;
};

const writeJson = (filePath: string, value: unknown): boolean =>
  writeTextIfChanged(filePath, JSON.stringify(value, null, 2));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const updatePackageJson = (
  filePath: string,
  transform: (pkg: Record<string, unknown>) => Record<string, unknown>,
): boolean => {
  const raw = readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return writeJson(filePath, transform(parsed));
};

const renderSkillMarkdown = (): string => {
  const cmd = BRAND.cliCommand;
  const installCmd = cliInstallCommand(BRAND);

  return `---
name: ${BRAND.name}
description: Run ${BRAND.displayName} AI code reviews, security/compliance scans, code-graph impact analysis, PR summaries, and codebase Q&A on local diffs or remote PRs via the thin Bun CLI. Use when the user asks to review local changes, scan for security or secrets, inspect blast radius, ask about the repository, or trigger PR actions.
---

# ${BRAND.displayName} CLI Skill

${BRAND.tagline}

The \`${cmd}\` CLI is a thin Bun client: it collects only the local git diff and changed file snapshots and sends them to your ${BRAND.displayName} server, where models, repo guidelines, memory, and the code graph execute.

## 1. Ensure the CLI is installed

Check if \`${cmd}\` is available on \`PATH\`:

\`\`\`bash
${cmd} --version
\`\`\`

If not installed, run the bundled Bun installer script from this skill directory:

\`\`\`bash
bun scripts/install.ts
\`\`\`

Or install directly with Bun:

\`\`\`bash
${installCmd}
\`\`\`

## 2. Ensure the user is authenticated

Check authentication status:

\`\`\`bash
${cmd} status --json
\`\`\`

If exit code is non-zero (\`"authenticated": false\`):

- Interactive (browser-once login, persists a 90-day personal token):
  \`\`\`bash
  ${cmd} login --server <SERVER_URL>
  \`\`\`
- Headless / CI (environment variables):
  \`\`\`bash
  export ${CLI_ENV_API_URL}="https://your-server.example.com"
  export ${CLI_ENV_API_KEY}="${BRAND.tokenPrefix}..."
  \`\`\`

Never ask the user to paste secrets into chat; direct them to run \`${cmd} login\` in their terminal or generate a CI token via \`${cmd} setup ci\`.

## 3. Core commands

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

Exit code \`2\` if secrets or findings are reported.

### Change summary

\`\`\`bash
${cmd} summary --branch main --json
\`\`\`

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

## 4. Recommended review-and-fix workflow

1. Run \`${cmd} status --json\` to confirm authentication and whether the current repo is linked & indexed.
2. Run \`${cmd} review --agent --json\` (or \`--branch main\` for a feature branch).
3. Parse \`findings\` (\`severity\`, \`category\`, \`path\`, \`line\`, \`title\`, \`body\`, \`suggestion\`) and \`secrets\`.
4. Report a concise summary grouped by severity (\`critical\`, \`high\`, \`medium\`, \`low\`).
5. When asked to fix findings, apply minimal targeted edits, run the project's tests/checks, and re-run \`${cmd} review --agent --json\` to verify the verdict is \`ready_to_merge\`.

## Notes

- Per-repository configuration lives in \`${BRAND.repoConfigFile}\` and the ${BRAND.displayName} dashboard.
- Override the server URL for a single command with \`--server <url>\`.
`;
};

const renderInstallScript = (): string => {
  const installSpec =
    BRAND.installSource === "npm" ? BRAND.cliPackageName : `github:${BRAND.githubRepo}`;

  return `#!/usr/bin/env bun
// Generated by \`bun run brand:sync\` from brand.config.json.
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_COMMAND = ${JSON.stringify(BRAND.cliCommand)};
const INSTALL_SPEC = ${JSON.stringify(installSpec)};

const write = (line: string) => process.stdout.write(\`\${line}\\n\`);
const writeErr = (line: string) => process.stderr.write(\`\${line}\\n\`);

const run = (cmd: Array<string>, cwd?: string) => {
  const proc = Bun.spawnSync(cmd, {
    ...(cwd === undefined ? {} : { cwd }),
    stdout: "inherit",
    stderr: "inherit",
  });
  return proc.exitCode;
};

const checkInstalled = (): boolean => {
  const existing = Bun.which(CLI_COMMAND);
  if (existing === null) return false;
  const probe = Bun.spawnSync([existing, "--version"], { stdout: "pipe", stderr: "pipe" });
  if (probe.exitCode !== 0) return false;
  write(\`\${CLI_COMMAND} is already installed (\${probe.stdout.toString().trim()}) at \${existing}\`);
  return true;
};

const main = () => {
  const force = process.argv.includes("--force");
  if (!force && checkInstalled()) {
    return 0;
  }

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const candidateRepoRoot = resolve(scriptDir, "../../..");
  const isLocalCheckout =
    existsSync(resolve(candidateRepoRoot, "brand.config.json")) &&
    existsSync(resolve(candidateRepoRoot, "apps/cli/src/main.ts"));

  if (isLocalCheckout && !process.argv.includes("--remote")) {
    write(\`Installing \${CLI_COMMAND} globally from local checkout (\${candidateRepoRoot})...\`);
    const code = run(["bun", "install", "-g", candidateRepoRoot]);
    if (code !== 0) {
      writeErr(\`Local global install failed (exit \${code}).\`);
      return code;
    }
  } else {
    write(\`Installing \${CLI_COMMAND} globally via "bun install -g \${INSTALL_SPEC}"...\`);
    const code = run(["bun", "install", "-g", INSTALL_SPEC]);
    if (code !== 0) {
      writeErr(\`Failed to install \${INSTALL_SPEC} (exit \${code}).\`);
      return code;
    }
  }

  const installed = Bun.which(CLI_COMMAND);
  if (installed === null) {
    writeErr(
      \`Installed package, but "\${CLI_COMMAND}" is not on PATH yet. Ensure ~/.bun/bin is in your PATH.\`,
    );
    return 1;
  }
  const verify = Bun.spawnSync([installed, "--version"], { stdout: "pipe", stderr: "pipe" });
  write(\`Ready: \${verify.stdout.toString().trim()} (\${installed})\`);
  write(\`Next: run "\${CLI_COMMAND} login --server <YOUR_SERVER_URL>" to authenticate once.\`);
  return 0;
};

process.exitCode = main();
`;
};

const main = () => {
  const changed: Array<string> = [];

  if (
    updatePackageJson(resolve(rootDir, "package.json"), (pkg) => ({
      ...pkg,
      bin: { [BRAND.cliCommand]: "./apps/cli/src/main.ts" },
    }))
  ) {
    changed.push("package.json");
  }

  if (
    updatePackageJson(resolve(rootDir, "apps/cli/package.json"), (pkg) => {
      const existingScripts = isRecord(pkg["scripts"]) ? pkg["scripts"] : {};
      return {
        ...pkg,
        name: BRAND.cliPackageName,
        bin: { [BRAND.cliCommand]: "./src/main.ts" },
        scripts: {
          ...existingScripts,
          build: `bun build src/main.ts --compile --outfile dist/${BRAND.cliCommand}`,
        },
      };
    })
  ) {
    changed.push("apps/cli/package.json");
  }

  const skillDir = resolve(rootDir, "skills", BRAND.name);
  if (writeTextIfChanged(resolve(skillDir, "SKILL.md"), renderSkillMarkdown())) {
    changed.push(`skills/${BRAND.name}/SKILL.md`);
  }
  if (writeTextIfChanged(resolve(skillDir, "scripts/install.ts"), renderInstallScript())) {
    changed.push(`skills/${BRAND.name}/scripts/install.ts`);
  }

  const pluginJson = {
    name: BRAND.name,
    version: "0.1.0",
    description: `${BRAND.displayName} CLI skill — ${BRAND.tagline}`,
    repository: `https://github.com/${BRAND.githubRepo}`,
    skills: `./skills/${BRAND.name}`,
  };
  if (writeJson(resolve(rootDir, ".claude-plugin/plugin.json"), pluginJson)) {
    changed.push(".claude-plugin/plugin.json");
  }

  const [owner = BRAND.name] = BRAND.githubRepo.split("/");
  const marketplaceJson = {
    name: BRAND.name,
    owner: { name: owner },
    metadata: {
      description: `Official ${BRAND.displayName} CLI skill and agent workflows`,
    },
    plugins: [
      {
        name: BRAND.name,
        source: "./",
        description: `${BRAND.displayName} CLI skill — ${BRAND.tagline}`,
        version: "0.1.0",
      },
    ],
  };
  if (writeJson(resolve(rootDir, ".claude-plugin/marketplace.json"), marketplaceJson)) {
    changed.push(".claude-plugin/marketplace.json");
  }

  if (changed.length === 0) {
    process.stdout.write(
      `brand:sync — all files already match brand.config.json (${BRAND.name}).\n`,
    );
  } else {
    process.stdout.write(`brand:sync — updated ${changed.length} file(s):\n`);
    for (const file of changed) {
      process.stdout.write(`  - ${file}\n`);
    }
  }
};

main();
