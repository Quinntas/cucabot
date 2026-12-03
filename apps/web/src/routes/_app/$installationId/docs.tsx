import { BRAND, CLI_ENV_API_KEY, CLI_ENV_API_URL, cliInstallCommand } from "@cucabot/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CopySnippet } from "#components/copy-snippet";
import { Page, PageHeader } from "#components/page";

export const Route = createFileRoute("/_app/$installationId/docs")({
  head: () => ({ meta: [{ title: `Docs · ${BRAND.displayName}` }] }),
  component: DocsPage,
});

const sections = [
  { id: "getting-started", title: "Getting started" },
  { id: "repository-config", title: "Repository configuration" },
  { id: "guidelines", title: "In-repository guidelines" },
  { id: "cli", title: "CLI installation" },
  { id: "mcp-server", title: "MCP server" },
  { id: "agent-skill", title: "Agent Skill" },
  { id: "ci", title: "CI and headless use" },
] as const;

const mcpConfigExample = JSON.stringify(
  {
    mcpServers: {
      [BRAND.cliCommand]: {
        command: BRAND.cliCommand,
        args: ["mcp"],
      },
    },
  },
  null,
  2,
);

const mcpTools = [
  {
    name: "cucabot_review",
    description:
      "Run AI code review on local git changes using guidelines, memory, and code graph.",
  },
  {
    name: "cucabot_graph",
    description: "Inspect code-graph impact, callers, definitions, and related tests.",
  },
  {
    name: "cucabot_ask",
    description: "Ask questions about the repository or local diff.",
  },
  {
    name: "cucabot_security",
    description: "Run secret scanning and SOC 2 / security compliance analysis.",
  },
  {
    name: "cucabot_summary",
    description: "Generate a concise PR-style summary for local changes.",
  },
] as const;

const configExample = `{
  "guidelines": {
    "autoDetect": ["**/REVIEW.md"],
    "patterns": [
      { "pattern": "**/migrations/*.sql", "instructions": "No destructive migrations." }
    ]
  }
}`;

const linkClass = "font-medium text-link hover:underline";

function DocsPage() {
  const params = Route.useParams();
  const origin = typeof window === "undefined" ? "http://localhost:3091" : window.location.origin;

  return (
    <Page>
      <PageHeader
        title="Docs"
        description={`Set up ${BRAND.displayName} for your repositories, terminal, and coding agent.`}
      />
      <div className="grid items-start gap-6 lg:grid-cols-[12rem_minmax(0,44rem)] lg:gap-10">
        <nav aria-label="On this page" className="rounded-lg border bg-card p-4 lg:sticky lg:top-6">
          <p className="mb-2 text-sm font-medium">On this page</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-2 text-sm lg:flex-col lg:gap-1">
            {sections.map(({ id, title }) => (
              <li key={id}>
                <Link
                  to="."
                  search={(current) => current}
                  hash={id}
                  className="block rounded-md py-1 text-muted-foreground hover:text-foreground lg:px-2 lg:hover:bg-muted"
                >
                  {title}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 space-y-8 text-sm leading-relaxed text-muted-foreground [&_h2]:text-base [&_h2]:font-semibold [&_h2]:text-foreground [&_section]:scroll-mt-6 [&_section]:space-y-3 [&_section+section]:border-t [&_section+section]:pt-6">
          <section id="getting-started">
            <h2>Getting started</h2>
            <ol className="list-decimal space-y-2 pl-5">
              <li>
                Open{" "}
                <Link className={linkClass} to="/$installationId/repositories" params={params}>
                  Repositories
                </Link>
                , install the GitHub App on the repositories you want reviewed, then sync from
                GitHub and enable those repositories.
              </li>
              <li>
                Connect a provider and choose review and fast models in{" "}
                <Link className={linkClass} to="/$installationId/models" params={params}>
                  Models
                </Link>
                .
              </li>
              <li>Open a pull request in an enabled repository to start using reviews.</li>
            </ol>
          </section>
          <section id="repository-config">
            <h2>Repository configuration</h2>
            <p>
              Set organization defaults in{" "}
              <Link className={linkClass} to="/$installationId/settings" params={params}>
                Settings
              </Link>
              . Select a repository in the sidebar to override those defaults. A{" "}
              <code>.cucabot.json</code> file at the root of the pull request’s base branch takes
              precedence over both.
            </p>
          </section>
          <section id="guidelines">
            <h2>In-repository guidelines</h2>
            <p>
              Commit <code>REVIEW.md</code> files in the directories they apply to. Deeper files
              take precedence, and the rules are read from the pull request’s base branch. Use{" "}
              <code>.cucabot.json</code> to configure guideline discovery and rules for specific
              file patterns.
            </p>
            <CopySnippet label=".cucabot.json example" command={configExample} />
            <p>
              Manage dashboard rules and the shared rules repository in{" "}
              <Link className={linkClass} to="/$installationId/guidelines" params={params}>
                Guidelines
              </Link>
              .
            </p>
          </section>
          <section id="cli">
            <h2>CLI installation</h2>
            <p>
              Install with Bun, then authenticate in your browser. Run a review from a local
              repository. The CLI sends the diff and changed file snapshots to this server for
              review.
            </p>
            <CopySnippet label="Install the CLI" command={cliInstallCommand()} />
            <CopySnippet label="Sign in" command={`${BRAND.cliCommand} login --server ${origin}`} />
            <CopySnippet
              label="Review a branch"
              command={`${BRAND.cliCommand} review --branch origin/main`}
            />
          </section>
          <section id="mcp-server">
            <h2>MCP server for AI coding agents</h2>
            <p>
              Expose {BRAND.displayName}’s code review, code graph, security scan, change summary,
              and codebase Q&amp;A directly as tools in Claude Code, Cursor, Codex, or Windsurf.
            </p>
            <CopySnippet
              label="MCP stdio config (~/.cursor/mcp.json or Claude Code)"
              command={mcpConfigExample}
            />
            <p>
              The MCP server reuses your CLI login (or <code>{CLI_ENV_API_KEY}</code> and{" "}
              <code>{CLI_ENV_API_URL}</code>) and exposes these tools:
            </p>
            <ul className="list-disc space-y-1.5 pl-5">
              {mcpTools.map(({ name, description }) => (
                <li key={name}>
                  <code>{name}</code> — {description}
                </li>
              ))}
            </ul>
          </section>
          <section id="agent-skill">
            <h2>Agent Skill</h2>
            <p>
              Use the Claude Code marketplace, or run the bundled installer from a checkout of the
              cucabot repository.
            </p>
            <CopySnippet
              label="Install in Claude Code"
              command={`claude plugin marketplace add ${BRAND.githubRepo} && claude plugin install ${BRAND.name}@${BRAND.name}`}
            />
            <CopySnippet
              label="Run the Bun installer"
              command={`bun skills/${BRAND.name}/scripts/install.ts`}
            />
            <p>
              Cursor, Antigravity, Codex, and T3 Code can also load the bundled{" "}
              <code>SKILL.md</code> directly.
            </p>
          </section>
          <section id="ci">
            <h2>CI and headless use</h2>
            <p>
              Create a CI token in{" "}
              <Link className={linkClass} to="/$installationId/cli" params={params}>
                CLI Tokens
              </Link>
              . Store it in your CI secret store as <code>{CLI_ENV_API_KEY}</code> and set{" "}
              <code>{CLI_ENV_API_URL}</code> to <code className="break-all">{origin}</code>.
            </p>
          </section>
        </div>
      </div>
    </Page>
  );
}
