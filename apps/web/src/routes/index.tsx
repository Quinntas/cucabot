import { type BillingInterval, BRAND, contactMailto } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { ToggleGroup, ToggleGroupItem } from "@cucabot/ui/components/toggle-group";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowRight,
  BookText,
  Brain,
  Check,
  ChevronDown,
  Cpu,
  ExternalLink,
  KeyRound,
  Lock,
  Mail,
  Network,
  ScanSearch,
  Server,
  ShieldCheck,
  Terminal,
  Wrench,
} from "lucide-react";
import { useState } from "react";
import { CopySnippet } from "#components/copy-snippet";
import { ClickUpIcon, JiraIcon, NotionIcon, SlackIcon } from "#components/integration-icons";
import {
  ArchitectureIllustration,
  CliWorkflowIllustration,
  CodeGraphIllustration,
  HeroReviewIllustration,
  MemoryLifecycleIllustration,
  SecurityShieldBadge,
} from "#components/marketing/illustrations";
import { PublicLayout } from "#components/marketing/public-shell";
import { GitHubIcon, GoogleCloudIcon, ProviderIcon } from "#components/provider-icons";
import {
  CLI_SNIPPETS,
  LANDING_FAQS,
  LANDING_PLANS,
  type LandingPlan,
  PR_COMMANDS,
  SUPPORTED_LANGUAGES,
  SUPPORTED_PROVIDERS,
} from "#lib/landing-data";
import { buildHomeJsonLd, buildSeoHead } from "#lib/seo";

const HOME_TITLE = `${BRAND.displayName} — AI code review that knows your codebase`;
const HOME_DESCRIPTION =
  "Self-hosted and cloud AI code review for GitHub PRs. Backed by a tree-sitter code graph, durable team review memory, CI fixer agents, and BYOK or GitHub/Google sign-in.";

export const Route = createFileRoute("/")({
  head: () =>
    buildSeoHead({
      title: HOME_TITLE,
      description: HOME_DESCRIPTION,
      path: "/",
      jsonLd: buildHomeJsonLd(LANDING_FAQS, LANDING_PLANS),
    }),
  component: LandingPage,
});

const formatLimit = (value: number | null, suffix = ""): string =>
  value === null ? "Unlimited" : `${value.toLocaleString()}${suffix}`;

const QUICKSTART_STEPS = [
  {
    step: "01",
    icon: GitHubIcon,
    title: "Install & opt in per repository",
    description:
      "Install the GitHub App on your organization or personal account. Every repo stays off until you explicitly flip it on.",
  },
  {
    step: "02",
    icon: Cpu,
    title: "Connect your model or account",
    description:
      "Bring an Anthropic, OpenAI, Gemini, OpenRouter, or Ollama key—or sign in with GitHub Models or Google Vertex AI.",
  },
  {
    step: "03",
    icon: ScanSearch,
    title: "Open a PR, ship cleaner code",
    description:
      "cucabot builds the tree-sitter code graph, reviews changes, suggests committable fixes, and learns from every resolved thread.",
  },
] as const;

const AGENT_CARDS = [
  {
    icon: ScanSearch,
    title: "Scannable reviews & auto-resolve",
    description:
      "Findings at a Glance table, review risk & effort badge, test-coverage delta, collapsible AI-agent fix prompts, and GitHub threads that auto-resolve once fixed.",
  },
  {
    icon: Wrench,
    title: "Graph-aware CI & Review Fixers",
    description:
      "Multi-file `@cucabot fix this` uses the code graph, while CI Fixer reads failure logs plus the PR diff and syntax-checks edits with tree-sitter before committing.",
  },
  {
    icon: ShieldCheck,
    title: "Deterministic secret & SOC 2 scan",
    description:
      "Catches leaked provider tokens, private keys, and connection strings deterministically before any LLM runs, plus Check Run annotations and SOC 2 diff scans.",
  },
  {
    icon: BookText,
    title: "Guideline playground & cost insights",
    description:
      "Dry-run new REVIEW.md rules on past PRs before rollout, dismiss findings straight into memory, and track prompt-cached tokens and cost per PR.",
  },
] as const;

function PricingCard({
  plan,
  interval,
}: {
  readonly plan: LandingPlan;
  readonly interval: BillingInterval;
}) {
  const price = interval === "year" ? plan.yearlyPriceUsd : plan.monthlyPriceUsd;
  const priceLabel = plan.contactSales || price === null ? "Custom" : `$${price}`;
  const periodLabel =
    plan.contactSales || price === null || price === 0 ? "" : interval === "year" ? "/yr" : "/mo";

  return (
    <Card
      className={
        plan.popular === true
          ? "relative flex flex-col justify-between border-link ring-1 ring-link/30"
          : "flex flex-col justify-between"
      }
    >
      <CardHeader className="gap-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">{plan.name}</CardTitle>
          {plan.popular === true ? <Badge>Most popular</Badge> : null}
        </div>
        <div className="flex items-baseline gap-1">
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{priceLabel}</span>
          {periodLabel === "" ? null : (
            <span className="text-xs text-muted-foreground">{periodLabel}</span>
          )}
        </div>
        <CardDescription className="text-[13px]">{plan.tagline}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-4">
        <ul className="space-y-1.5 text-xs text-muted-foreground">
          <li className="flex justify-between gap-2">
            <span>Enabled repos</span>
            <span className="font-mono text-foreground tabular-nums">
              {formatLimit(plan.limits.maxEnabledRepos)}
            </span>
          </li>
          <li className="flex justify-between gap-2">
            <span>Team members</span>
            <span className="font-mono text-foreground tabular-nums">
              {formatLimit(plan.limits.maxMembers)}
            </span>
          </li>
          <li className="flex justify-between gap-2">
            <span>{plan.tier === "free" ? "Reviews / month" : "Reviews / billing period"}</span>
            <span className="font-mono text-foreground tabular-nums">
              {formatLimit(plan.limits.reviewsPerMonth)}
            </span>
          </li>
          <li className="flex justify-between gap-2">
            <span>
              {plan.tier === "free" ? "Agent runs / month" : "Agent runs / billing period"}
            </span>
            <span className="font-mono text-foreground tabular-nums">
              {formatLimit(plan.limits.agentRunsPerMonth)}
            </span>
          </li>
          <li className="flex justify-between gap-2">
            <span>Insights history</span>
            <span className="font-mono text-foreground tabular-nums">
              {formatLimit(plan.limits.insightsHistoryDays, "d")}
            </span>
          </li>
          <li className="flex justify-between gap-2">
            <span>Changed lines / review</span>
            <span className="font-mono text-foreground tabular-nums">
              {formatLimit(plan.limits.maxChangedLinesPerReview)}
            </span>
          </li>
          {plan.limits.hostedModelRunsPerMonth === 0 ? null : (
            <li className="flex justify-between gap-2">
              <span>Hosted model runs</span>
              <span className="font-mono text-foreground tabular-nums">
                {formatLimit(plan.limits.hostedModelRunsPerMonth)}
              </span>
            </li>
          )}
        </ul>

        <div className="border-t pt-3">
          <ul className="space-y-2 text-xs text-muted-foreground">
            {plan.highlights.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <Check className="mt-0.5 size-3.5 shrink-0 text-link" aria-hidden />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </CardContent>

      <CardFooter>
        {plan.contactSales ? (
          <Button variant="outline" className="w-full" asChild>
            <a href={contactMailto(`${BRAND.displayName} Business plan`)}>
              <Mail className="size-4" aria-hidden />
              Contact sales
            </a>
          </Button>
        ) : (
          <Button
            variant={plan.popular === true ? "default" : "outline"}
            className="w-full"
            asChild
          >
            <Link to="/login">
              {plan.tier === "free" ? "Start free with GitHub" : `Get started with ${plan.name}`}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

function LandingPage() {
  const [interval, setInterval] = useState<BillingInterval>("month");
  const githubUrl = `https://github.com/${BRAND.githubRepo}`;

  return (
    <PublicLayout>
      {/* Hero section */}
      <section className="relative overflow-hidden border-b">
        <div
          className="pointer-events-none absolute -top-48 left-1/2 h-[420px] w-[780px] -translate-x-1/2 rounded-full bg-brand/10 blur-3xl dark:bg-brand/12"
          aria-hidden
        />
        <div className="relative mx-auto max-w-6xl px-4 pt-14 pb-16 sm:px-6 lg:pt-20 lg:pb-24">
          <div className="grid items-center gap-12 lg:grid-cols-[1.02fr_1.08fr]">
            <div className="min-w-0 space-y-6">
              <div className="inline-flex items-center gap-2 rounded-full border bg-card px-3 py-1 font-mono text-[11px] text-muted-foreground">
                <span className="size-1.5 rounded-full bg-success" aria-hidden />
                <span>Self-hosted &amp; cloud · Tree-sitter code graph</span>
              </div>

              <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl lg:leading-[1.08]">
                AI code review that reads your code graph and learns your team.
              </h1>

              <p className="max-w-xl text-base leading-relaxed text-muted-foreground">
                {BRAND.displayName} reviews GitHub pull requests with full cross-file context—not
                isolated diffs. Catch real bugs and secrets before merge, suppress repeated noise
                with durable review memory, and run with your own model keys or self-hosted Docker.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button size="lg" asChild>
                  <Link to="/login">
                    <GitHubIcon className="size-4" />
                    Start reviewing free
                    <ArrowRight className="size-4" aria-hidden />
                  </Link>
                </Button>
                <Button size="lg" variant="outline" asChild>
                  <a href="#security">
                    <Server className="size-4" aria-hidden />
                    Self-host with Docker
                  </a>
                </Button>
              </div>

              <ul className="flex flex-wrap gap-x-5 gap-y-2 pt-1 text-xs text-muted-foreground">
                <li className="inline-flex items-center gap-1.5">
                  <Check className="size-3.5 text-link" aria-hidden />
                  Free tier forever · No credit card
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <Check className="size-3.5 text-link" aria-hidden />
                  Opt-in per repository
                </li>
                <li className="inline-flex items-center gap-1.5">
                  <Check className="size-3.5 text-link" aria-hidden />
                  Zero training on your code
                </li>
              </ul>
            </div>

            <HeroReviewIllustration />
          </div>
        </div>
      </section>

      {/* Real ecosystem & capability strip */}
      <section aria-label="Supported ecosystem" className="border-b bg-card/40">
        <div className="mx-auto grid max-w-6xl gap-6 px-4 py-8 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
          <div className="space-y-1.5">
            <p className="eyebrow">Code graph AST</p>
            <p className="text-sm font-semibold">7 languages indexed</p>
            <p className="font-mono text-xs text-muted-foreground">
              {SUPPORTED_LANGUAGES.join(" · ")}
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="eyebrow">Model freedom</p>
            <p className="text-sm font-semibold">8 LLM providers</p>
            <p className="text-xs text-muted-foreground">
              BYOK keys, GitHub Models, Vertex AI, or local Ollama
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="eyebrow">Critic-verified review</p>
            <p className="text-sm font-semibold">Independent finding verification</p>
            <p className="text-xs text-muted-foreground">
              Disproves false positives before posting, auto-resolves fixed threads
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="eyebrow">Workflow integrations</p>
            <div className="flex items-center gap-3 pt-0.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                <JiraIcon className="size-4" /> Jira
              </span>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                <ClickUpIcon className="size-4" /> ClickUp
              </span>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                <NotionIcon className="size-4" /> Notion
              </span>
              <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                <SlackIcon className="size-4" /> Slack
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Feature Deep-Dives */}
      <section id="features" className="scroll-mt-20 border-b">
        <div className="mx-auto max-w-6xl space-y-20 px-4 py-16 sm:px-6 lg:py-24">
          <div className="max-w-2xl space-y-3">
            <span className="eyebrow">Context, not noise</span>
            <h2 className="text-3xl font-semibold tracking-tight text-balance">
              Built for teams tired of noisy AI comments that miss real bugs.
            </h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Every pull request review combines your live code graph, directory-scoped guidelines,
              and resolved-thread memory before posting a single line.
            </p>
          </div>

          {/* Deep-dive 1: Code Graph */}
          <div className="grid items-center gap-10 lg:grid-cols-2">
            <div className="space-y-5">
              <div className="inline-flex items-center gap-2 font-mono text-xs text-link">
                <Network className="size-4" aria-hidden />
                <span>01 · TREE-SITTER CODE GRAPH</span>
              </div>
              <h3 className="text-2xl font-semibold tracking-tight">
                Catches cross-file regressions that diff-only bots never see.
              </h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {BRAND.displayName} reads enclosing functions, file imports, and deleted lines while
                parsing changed PR files on-the-fly with tree-sitter—resolving{" "}
                <code className="rounded-sm bg-muted px-1 py-0.5 text-xs">tsconfig.json</code> path
                aliases and monorepo workspace packages. Candidate findings then pass a skeptic
                verification stage before a single comment lands.
              </p>
              <ul className="space-y-2.5 text-sm text-muted-foreground">
                <li className="flex items-start gap-2.5">
                  <Check className="mt-0.5 size-4 shrink-0 text-link" aria-hidden />
                  <span>
                    <strong className="font-medium text-foreground">
                      Risk-clustered batching &amp; caching:
                    </strong>{" "}
                    groups related files with their tests, prioritizes high-risk paths under PR
                    limits, and shares static prefixes for prompt caching.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check className="mt-0.5 size-4 shrink-0 text-link" aria-hidden />
                  <span>
                    <strong className="font-medium text-foreground">
                      Test delta &amp; interactive graph:
                    </strong>{" "}
                    flags modified code whose linked tests were not updated, with visual graph
                    inspection in the dashboard and{" "}
                    <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs">cucabot graph</code>
                    .
                  </span>
                </li>
              </ul>
            </div>
            <CodeGraphIllustration />
          </div>

          {/* Deep-dive 2: Review Memory */}
          <div className="grid items-center gap-10 lg:grid-cols-2">
            <div className="order-2 lg:order-1">
              <MemoryLifecycleIllustration />
            </div>
            <div className="order-1 space-y-5 lg:order-2">
              <div className="inline-flex items-center gap-2 font-mono text-xs text-link">
                <Brain className="size-4" aria-hidden />
                <span>02 · DURABLE REVIEW MEMORY</span>
              </div>
              <h3 className="text-2xl font-semibold tracking-tight">
                Learns your conventions. Mutes noise permanently.
              </h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Whenever your team resolves a review thread with replies—even before a PR merges—or
                applies a fix on a merged PR, {BRAND.displayName} extracts the durable pattern.
                Confidence grows with repetition, and patterns proven across 2+ repositories promote
                to organization-wide norms.
              </p>
              <ul className="space-y-2.5 text-sm text-muted-foreground">
                <li className="flex items-start gap-2.5">
                  <Check className="mt-0.5 size-4 shrink-0 text-link" aria-hidden />
                  <span>
                    <strong className="font-medium text-foreground">
                      Active dashboard tuning loop:
                    </strong>{" "}
                    dismiss or mark findings fixed, turn any finding into a memory or guideline,
                    inspect injected symbols, and dry-run rules on past PRs.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <Check className="mt-0.5 size-4 shrink-0 text-link" aria-hidden />
                  <span>
                    <strong className="font-medium text-foreground">
                      Negative-feedback learning:
                    </strong>{" "}
                    react 👎 to distill &ldquo;do not flag&rdquo; suppression rules, while fixed PR
                    threads auto-resolve cleanly on your next push.
                  </span>
                </li>
              </ul>
            </div>
          </div>

          {/* Deep-dive 3: Agents & PR Commands */}
          <div className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
            <div className="grid gap-4 sm:grid-cols-2">
              {AGENT_CARDS.map((card) => (
                <Card key={card.title}>
                  <CardHeader className="gap-2 pb-3">
                    <div className="flex size-9 items-center justify-center rounded-lg bg-muted">
                      <card.icon className="size-4 text-link" aria-hidden />
                    </div>
                    <CardTitle className="text-base">{card.title}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-[13px] leading-relaxed text-muted-foreground">
                      {card.description}
                    </p>
                  </CardContent>
                </Card>
              ))}
            </div>

            <Card className="flex flex-col justify-between">
              <CardHeader>
                <span className="eyebrow">In-thread PR commands</span>
                <CardTitle className="text-lg">
                  Talk to {BRAND.displayName} right in GitHub
                </CardTitle>
                <CardDescription className="text-[13px]">
                  Mention <code className="rounded-sm bg-muted px-1 py-0.5">@{BRAND.botAlias}</code>{" "}
                  or enable automatic thread replies to collaborate directly inside pull requests.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="divide-y text-xs">
                  {PR_COMMANDS.map((item) => (
                    <li
                      key={item.command}
                      className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    >
                      <code className="shrink-0 font-mono font-medium text-link">
                        {item.command}
                      </code>
                      <span className="text-muted-foreground sm:text-right">{item.effect}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* How it works (3 steps) */}
      <section id="how-it-works" className="scroll-mt-20 border-b bg-card/30">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-20">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-xl space-y-2">
              <span className="eyebrow">5-minute quickstart</span>
              <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
                From install to first review in three steps.
              </h2>
            </div>
            <Button variant="outline" size="sm" asChild>
              <Link to="/login">
                Connect GitHub App
                <ArrowRight className="size-3.5" aria-hidden />
              </Link>
            </Button>
          </div>

          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {QUICKSTART_STEPS.map((item) => (
              <Card key={item.step}>
                <CardHeader className="gap-3">
                  <div className="flex items-center justify-between">
                    <div className="flex size-9 items-center justify-center rounded-lg bg-muted">
                      <item.icon className="size-4 text-link" aria-hidden />
                    </div>
                    <span className="font-mono text-xs text-muted-foreground">{item.step}</span>
                  </div>
                  <CardTitle className="text-base">{item.title}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {item.description}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* CLI & Agent Skill */}
      <section id="cli" className="scroll-mt-20 border-b">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
          <div className="grid items-center gap-10 lg:grid-cols-[0.95fr_1.05fr]">
            <div className="min-w-0 space-y-5">
              <div className="inline-flex items-center gap-2 font-mono text-xs text-link">
                <Terminal className="size-4" aria-hidden />
                <span>MCP SERVER · BUN CLI · AGENT SKILL</span>
              </div>
              <h2 className="text-3xl font-semibold tracking-tight text-balance">
                Review locally before you push. Connect natively to your coding agent via MCP.
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Run <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs">cucabot mcp</code>{" "}
                or the thin Bun CLI to reuse your server&apos;s code graph, local{" "}
                <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs">REVIEW.md</code>{" "}
                guidelines, and team memory right inside Claude Code, Cursor, Codex, Windsurf,
                Antigravity, or T3 Code—plus copy-ready AI fix prompts in every PR comment.
              </p>

              <div className="space-y-3 pt-1">
                <CopySnippet label="Install CLI with Bun" command={CLI_SNIPPETS.install} />
                <CopySnippet
                  label="Start native MCP server for IDEs & agents"
                  command={CLI_SNIPPETS.mcpServer}
                />
                <CopySnippet
                  label="Install Claude Code plugin"
                  command={CLI_SNIPPETS.claudePlugin}
                />
                <CopySnippet
                  label="Run local agent review & graph impact"
                  command={CLI_SNIPPETS.localReview}
                />
              </div>
            </div>

            <CliWorkflowIllustration />
          </div>
        </div>
      </section>

      {/* Security, BYOK & Self-Hosting */}
      <section id="security" className="scroll-mt-20 border-b bg-card/30">
        <div className="mx-auto max-w-6xl space-y-12 px-4 py-16 sm:px-6 lg:py-24">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl space-y-3">
              <span className="eyebrow">Yours to run</span>
              <h2 className="text-3xl font-semibold tracking-tight text-balance">
                Bring your own model keys. Self-host in one command or run on cloud.
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Every API key and integration secret is encrypted at rest with AES-256-GCM. Run
                completely inside your own VPC with Docker Compose or Dokploy, or use managed cloud
                with the exact same privacy boundaries.
              </p>
            </div>
            <SecurityShieldBadge />
          </div>

          <ArchitectureIllustration />

          <div className="grid gap-6 lg:grid-cols-3">
            <Card>
              <CardHeader className="gap-2">
                <KeyRound className="size-4 text-link" aria-hidden />
                <CardTitle className="text-base">8 model providers, zero lock-in</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                  {SUPPORTED_PROVIDERS.map((provider) => (
                    <li key={provider.name} className="flex min-w-0 items-center gap-1.5">
                      <ProviderIcon
                        provider={provider.provider}
                        className="size-3.5 shrink-0 text-foreground"
                      />
                      <span className="truncate font-medium text-foreground">{provider.name}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-3 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <GitHubIcon className="size-3.5 text-foreground" /> GitHub Models
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <GoogleCloudIcon className="size-3.5" /> Google Vertex AI
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="gap-2">
                <Lock className="size-4 text-link" aria-hidden />
                <CardTitle className="text-base">Hardened by default</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2 text-[13px] text-muted-foreground">
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-link" aria-hidden />
                    <span>
                      Base-branch-only <code className="text-xs">.cucabot.json</code> and{" "}
                      <code className="text-xs">REVIEW.md</code> prevent PR prompt injection.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-link" aria-hidden />
                    <span>
                      AES-256-GCM vault for model keys &amp; webhooks; encrypted OAuth tokens.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-link" aria-hidden />
                    <span>
                      Transparent{" "}
                      <Link to="/privacy" className="text-link underline underline-offset-4">
                        Privacy
                      </Link>
                      ,{" "}
                      <Link to="/terms" className="text-link underline underline-offset-4">
                        Terms
                      </Link>
                      , and{" "}
                      <Link to="/cookies" className="text-link underline underline-offset-4">
                        Cookie
                      </Link>{" "}
                      policies.
                    </span>
                  </li>
                </ul>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="gap-2">
                <Server className="size-4 text-link" aria-hidden />
                <CardTitle className="text-base">One-command self-hosting</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-[13px] text-muted-foreground">
                  Spin up PostgreSQL, the API worker, and the dashboard locally or on Dokploy with
                  automatic migrations.
                </p>
                <CopySnippet label="Docker Compose" command={CLI_SNIPPETS.docker} />
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="scroll-mt-20 border-b">
        <div className="mx-auto max-w-6xl space-y-10 px-4 py-16 sm:px-6 lg:py-24">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl space-y-2">
              <span className="eyebrow">Transparent pricing</span>
              <h2 className="text-3xl font-semibold tracking-tight">
                Start free on cloud, or self-host unlimited.
              </h2>
              <p className="text-sm text-muted-foreground">
                No per-seat surprises. Upgrade per GitHub installation via Polar.sh when your team
                needs full CI fixer automation and org-wide norms.
              </p>
            </div>

            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={interval}
              onValueChange={(value) => {
                if (value === "month" || value === "year") {
                  setInterval(value);
                }
              }}
              aria-label="Billing interval"
            >
              <ToggleGroupItem value="month" className="px-3 text-xs">
                Monthly
              </ToggleGroupItem>
              <ToggleGroupItem value="year" className="px-3 text-xs">
                Yearly (2 months free)
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {LANDING_PLANS.map((plan) => (
              <PricingCard key={plan.tier} plan={plan} interval={interval} />
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card p-5">
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand-soft-foreground">
                <Server className="size-4" aria-hidden />
              </div>
              <div className="space-y-0.5">
                <p className="text-sm font-semibold">Self-hosting on your own infrastructure?</p>
                <p className="text-[13px] text-muted-foreground">
                  Deploy with Docker Compose or Dokploy—all plan limits and automation features are
                  unlocked when Polar billing is disabled.
                </p>
              </div>
            </div>
            <Button variant="outline" size="sm" asChild>
              <a href={`${githubUrl}#self-hosting-with-docker`} target="_blank" rel="noreferrer">
                <GitHubIcon className="size-4" />
                View self-hosting guide
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            </Button>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="scroll-mt-20 border-b bg-card/30">
        <div className="mx-auto max-w-4xl px-4 py-16 sm:px-6 lg:py-24">
          <div className="space-y-2 text-center">
            <span className="eyebrow">Frequently asked questions</span>
            <h2 className="text-3xl font-semibold tracking-tight">Answers for engineering teams</h2>
            <p className="text-sm text-muted-foreground">
              Straight facts about code graph indexing, privacy, self-hosting, and model billing.
            </p>
          </div>

          <div className="mt-10 divide-y rounded-xl border bg-card">
            {LANDING_FAQS.map((item) => (
              <details key={item.question} className="group px-5 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-medium text-foreground">
                  <span>{item.question}</span>
                  <ChevronDown
                    className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                    aria-hidden
                  />
                </summary>
                <p className="mt-3 pr-6 text-sm leading-relaxed text-muted-foreground">
                  {item.answer}
                </p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* Final Conversion CTA */}
      <section className="relative overflow-hidden">
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-48 bg-gradient-to-t from-brand/10 to-transparent"
          aria-hidden
        />
        <div className="relative mx-auto max-w-4xl px-4 py-16 text-center sm:px-6 lg:py-24">
          <div className="space-y-4">
            <span className="eyebrow">Ready in five minutes</span>
            <h2 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
              Give every pull request a reviewer that actually knows your codebase.
            </h2>
            <p className="mx-auto max-w-xl text-sm leading-relaxed text-muted-foreground">
              Start on the free cloud tier with GitHub or Google sign-in, or deploy{" "}
              {BRAND.displayName} inside your own Docker stack today.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <Button size="lg" asChild>
                <Link to="/login">
                  <GitHubIcon className="size-4" />
                  Start reviewing free
                  <ArrowRight className="size-4" aria-hidden />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <a href={githubUrl} target="_blank" rel="noreferrer">
                  Explore on GitHub
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              </Button>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
