import { queryKeys } from "@cucabot/client";
import {
  defaultRepoConfig,
  type InstallationSettings,
  RepoConfig,
  type ScopedSettingsView,
} from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { FieldGroup, FieldSeparator } from "@cucabot/ui/components/field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@cucabot/ui/components/tabs";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { ScopeSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/settings")({
  validateSearch: ScopeSearch,
  loaderDeps: ({ search }) => ({ repo: search.repo }),
  loader: ({ context, params, deps }) =>
    context.queryClient.ensureQueryData(context.queries.settings(params.installationId, deps.repo)),
  head: () => ({ meta: [{ title: "Settings · cucabot" }] }),
  component: SettingsPage,
});

const decodeConfig = Schema.decodeUnknownOption(RepoConfig);
const encodeConfig = Schema.encodeSync(RepoConfig);

const effectiveConfig = (settings: InstallationSettings): RepoConfig =>
  Option.getOrElse(decodeConfig(settings.defaults ?? {}), () => defaultRepoConfig);

const SENSITIVITY = [
  { value: "low", label: "Low — only critical and high-confidence issues" },
  { value: "medium", label: "Medium — bugs, security, performance (recommended)" },
  { value: "high", label: "High — everything, including style" },
];

const SUMMARY_LEVELS = [
  { value: "basic", label: "Basic — compact overview, bullets & risks (default)" },
  { value: "detailed", label: "Detailed — overview, bullets, walkthrough, risks & testing" },
];

const GRAPH_DEPTHS = [
  { value: "1", label: "1 hop — direct callers & definitions (fastest)" },
  { value: "2", label: "2 hops — callers + transitive dependents (recommended)" },
  { value: "3", label: "3 hops — deep architectural context" },
];

const CONTEXT_BUDGETS = [
  { value: "6000", label: "6,000 tokens — compact" },
  { value: "12000", label: "12,000 tokens — balanced (recommended)" },
  { value: "24000", label: "24,000 tokens — generous" },
  { value: "32000", label: "32,000 tokens — maximum" },
];

const BLOCKING_EVIDENCE = [
  { value: "reproduced", label: "Reproduced — only findings shown to fail" },
  { value: "traced", label: "Traced — the code path was followed (recommended)" },
  { value: "likely", label: "Likely — strong signal, not fully traced" },
];

const APPROVAL_MODES = [
  { value: "off", label: "Off — never auto-approve" },
  { value: "shadow", label: "Shadow — report what it would approve" },
  { value: "on", label: "On — approve low-risk pull requests" },
];

const RISK_LEVELS = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

const SEVERITY_OPTIONS = [
  { value: "critical", label: "Critical" },
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
  { value: "info", label: "Info" },
];

const REVIEWER_ROUTING = [
  { value: "off", label: "Off" },
  { value: "suggest", label: "Suggest in the review" },
  { value: "assign", label: "Request their review" },
];

function Section({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>{children}</FieldGroup>
      </CardContent>
    </Card>
  );
}

function SettingsForm({
  installationId,
  repoId,
  repoName,
  scoped,
  isAdmin,
}: {
  readonly installationId: number;
  readonly repoId: number | undefined;
  readonly repoName: string | undefined;
  readonly scoped: ScopedSettingsView;
  readonly isAdmin: boolean;
}) {
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const config = effectiveConfig(scoped.effective);
  const hasOverride = repoId !== undefined && scoped.settings.defaults !== undefined;

  const resetOverrides = useMutation({
    mutationFn: async () => {
      const { defaults: _removed, ...rest } = scoped.settings;
      await api.updateSettings(installationId, rest, repoId);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) });
      toast.success(`Reset ${repoName ?? "repository"} to org defaults`);
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      reviews: {
        auto: config.reviews.auto,
        onPush: config.reviews.onPush,
        onDraft: config.reviews.onDraft,
        afterWorkflow: config.reviews.afterWorkflow,
        allowApprove: config.reviews.allowApprove,
        requestChanges: config.reviews.requestChanges,
        codeSuggestions: config.reviews.codeSuggestions,
        outsideDiffComments: config.reviews.outsideDiffComments,
        suppressRepeated: config.reviews.suppressRepeated,
        replyToThreads: config.reviews.replyToThreads,
        sensitivity: config.reviews.sensitivity,
        skipFiles: [...config.reviews.skipFiles] as ReadonlyArray<string>,
        excludedLabels: [...config.reviews.excludedLabels] as ReadonlyArray<string>,
        excludedUsers: [...config.reviews.excludedUsers] as ReadonlyArray<string>,
        mutedCategories: [...config.reviews.mutedCategories] as ReadonlyArray<string>,
        maxFiles: config.reviews.maxFiles,
        maxFileLines: config.reviews.maxFileLines,
        maxTotalLines: config.reviews.maxTotalLines,
        maxComments: config.reviews.maxComments,
      },
      summary: { auto: config.summary.auto, level: config.summary.level },
      agents: {
        ciFixer: config.agents.ciFixer,
        reviewFixer: config.agents.reviewFixer,
        dependencyBundler: config.agents.dependencyBundler,
        securityScan: config.agents.securityScan,
        maxCiFixAttempts: config.agents.maxCiFixAttempts,
      },
      codeGraph: {
        enabled: config.codeGraph.enabled,
        depth: String(config.codeGraph.depth),
        contextTokens: String(config.codeGraph.contextTokens),
      },
      blockingEvidence: config.reviews.blockingEvidence,
      agentInstructions: config.guidelines.agentInstructions,
      approval: {
        mode: config.approval.mode,
        maxRisk: config.approval.maxRisk,
        minBlockingSeverity: config.approval.minBlockingSeverity,
        neverApprovePaths: [...config.approval.neverApprovePaths] as ReadonlyArray<string>,
        neverApproveAuthors: [...config.approval.neverApproveAuthors] as ReadonlyArray<string>,
        maxChangedLines: config.approval.maxChangedLines,
      },
      routing: {
        labels: config.routing.labels,
        reviewers: config.routing.reviewers,
        maxReviewers: config.routing.maxReviewers,
        splitNudge: config.routing.splitNudge,
        splitNudgeLines: config.routing.splitNudgeLines,
      },
      security: {
        dependencies: config.security.dependencies,
        supplyChain: config.security.supplyChain,
        iac: config.security.iac,
        blockOn: config.security.blockOn,
        licenseDeny: [...config.security.licenseDeny] as ReadonlyArray<string>,
        licenseAllow: [...config.security.licenseAllow] as ReadonlyArray<string>,
      },
      research: {
        mcp: config.research.mcp,
        webSearch: config.research.webSearch,
        maxCalls: config.research.maxCalls,
      },
      memory: {
        requireApproval: config.memory.requireApproval,
        codeOwnerWeight: config.memory.codeOwnerWeight,
        learnFromMissed: config.memory.learnFromMissed,
      },
    },
    onSubmit: async ({ value }) => {
      const next = decodeConfig({
        ...config,
        reviews: {
          ...config.reviews,
          ...value.reviews,
          blockingEvidence: value.blockingEvidence,
        },
        guidelines: { ...config.guidelines, agentInstructions: value.agentInstructions },
        approval: { ...config.approval, ...value.approval },
        routing: { ...config.routing, ...value.routing },
        security: { ...config.security, ...value.security },
        research: { ...config.research, ...value.research },
        memory: { ...config.memory, ...value.memory },
        summary: value.summary,
        agents: {
          ...config.agents,
          ...value.agents,
        },
        codeGraph: {
          ...config.codeGraph,
          enabled: value.codeGraph.enabled,
          depth: Number(value.codeGraph.depth),
          contextTokens: Number(value.codeGraph.contextTokens),
        },
      });
      if (Option.isNone(next)) {
        toast.error("Some settings are invalid");
        return;
      }
      await api.updateSettings(
        installationId,
        {
          ...scoped.settings,
          defaults: { ...scoped.settings.defaults, ...encodeConfig(next.value) },
        },
        repoId,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) });
      toast.success(
        repoName === undefined ? "Org defaults saved" : `Saved overrides for ${repoName}`,
      );
    },
  });

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <PageHeader
        title="Settings"
        description={
          repoName === undefined
            ? "Organization-wide review, summary, agent, and code-graph defaults. Per-repository overrides and .cucabot.json take precedence."
            : `Overrides for ${repoName}. Changes here override org defaults; .cucabot.json in the base branch overrides both.`
        }
        actions={
          <div className="flex items-center gap-2">
            {repoId !== undefined ? (
              <Badge variant={hasOverride ? "default" : "outline"}>
                {hasOverride ? "Custom override" : "Inherited from org"}
              </Badge>
            ) : null}
            {hasOverride ? (
              <AdminButton
                isAdmin={isAdmin}
                type="button"
                variant="outline"
                size="sm"
                disabled={resetOverrides.isPending}
                onClick={() => resetOverrides.mutate()}
              >
                <RotateCcw className="size-3.5" />
                Reset to org defaults
              </AdminButton>
            ) : null}
            {isAdmin ? (
              <form.AppForm>
                <form.SubmitButton
                  label={repoName === undefined ? "Save defaults" : "Save overrides"}
                />
              </form.AppForm>
            ) : null}
          </div>
        }
      />

      <Tabs defaultValue="reviews" className="flex flex-col gap-6">
        <TabsList>
          <TabsTrigger value="reviews">Reviews</TabsTrigger>
          <TabsTrigger value="exclusions">Exclusions & Limits</TabsTrigger>
          <TabsTrigger value="agents">Agents & Summaries</TabsTrigger>
          <TabsTrigger value="code-graph">Code Graph</TabsTrigger>
          <TabsTrigger value="policy">Merge Policy</TabsTrigger>
          <TabsTrigger value="routing">Routing</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
          <TabsTrigger value="context">Context & Memory</TabsTrigger>
        </TabsList>

        <TabsContent value="reviews">
          <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
            <Section
              title="Triggers"
              description="When cucabot reviews pull requests automatically."
            >
              <form.AppField name="reviews.auto">
                {(field) => <field.SwitchField label="Review new pull requests" />}
              </form.AppField>
              <form.AppField name="reviews.onPush">
                {(field) => (
                  <field.SwitchField
                    label="Review new pushes"
                    description="Automatically review new commits pushed to an open PR, 30 seconds after the last push. A newer push cancels a waiting or running review and starts over (off by default — request re-reviews with @cucabot review or the re-review checkbox)."
                  />
                )}
              </form.AppField>
              <form.AppField name="reviews.onDraft">
                {(field) => <field.SwitchField label="Review draft pull requests" />}
              </form.AppField>
              <form.AppField name="reviews.afterWorkflow">
                {(field) => (
                  <field.SwitchField
                    label="Wait for CI"
                    description="Only start automatic reviews after a workflow run succeeds."
                  />
                )}
              </form.AppField>
            </Section>

            <Section title="Review behavior" description="Noise control, comments, and approvals.">
              <form.AppField name="reviews.sensitivity">
                {(field) => <field.SelectField label="Sensitivity" options={SENSITIVITY} />}
              </form.AppField>
              <form.AppField name="reviews.codeSuggestions">
                {(field) => (
                  <field.SwitchField
                    label="Committable suggestions"
                    description="Attach one-click GitHub suggestion blocks when a concrete fix exists."
                  />
                )}
              </form.AppField>
              <form.AppField name="reviews.outsideDiffComments">
                {(field) => <field.SwitchField label="Comment on issues outside the diff" />}
              </form.AppField>
              <form.AppField name="reviews.suppressRepeated">
                {(field) => <field.SwitchField label="Collapse previously raised issues" />}
              </form.AppField>
              <form.AppField name="reviews.replyToThreads">
                {(field) => (
                  <field.SwitchField
                    label="Reply to review thread follow-ups"
                    description="Automatically post a follow-up reply in the same thread when someone responds to a cucabot review comment (no @mention needed)."
                  />
                )}
              </form.AppField>
              <FieldSeparator />
              <form.AppField name="reviews.allowApprove">
                {(field) => <field.SwitchField label="Approve when ready to merge" />}
              </form.AppField>
              <form.AppField name="reviews.requestChanges">
                {(field) => (
                  <field.SwitchField
                    label="Request changes on blockers"
                    description="Requires approvals to be enabled."
                  />
                )}
              </form.AppField>
            </Section>
          </fieldset>
        </TabsContent>

        <TabsContent value="exclusions">
          <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
            <Section
              title="Exclusions"
              description="Files, labels, and authors cucabot should skip. Press Enter to add."
            >
              <form.AppField name="reviews.skipFiles">
                {(field) => (
                  <field.TagListField
                    label="Skip files (globs)"
                    placeholder="docs/** or *.snap"
                    description="Matching file paths are excluded from reviews."
                  />
                )}
              </form.AppField>
              <form.AppField name="reviews.excludedLabels">
                {(field) => (
                  <field.TagListField
                    label="Excluded PR labels"
                    placeholder="skip-review"
                    description="PRs with any of these labels won't be auto-reviewed."
                  />
                )}
              </form.AppField>
              <form.AppField name="reviews.excludedUsers">
                {(field) => (
                  <field.TagListField
                    label="Excluded authors"
                    placeholder="renovate[bot]"
                    description="PRs opened by these GitHub usernames are skipped."
                  />
                )}
              </form.AppField>
              <form.AppField name="reviews.mutedCategories">
                {(field) => (
                  <field.TagListField
                    label="Muted finding categories"
                    placeholder="style"
                    description="Findings in these categories aren't posted unless they're blockers. The Overview's calibration card suggests noisy ones."
                  />
                )}
              </form.AppField>
            </Section>

            <Section
              title="Review limits"
              description="Guardrails for very large pull requests. Anything left out is listed in the review. Set a limit to 0 to turn it off."
            >
              <form.AppField name="reviews.maxFiles">
                {(field) => (
                  <field.NumberField
                    label="Max files per review"
                    min={0}
                    description="Files past this limit are not reviewed."
                  />
                )}
              </form.AppField>
              <form.AppField name="reviews.maxFileLines">
                {(field) => (
                  <field.NumberField
                    label="Max changed lines per file"
                    min={0}
                    step={100}
                    description="Larger files are skipped; they are usually generated or vendored."
                  />
                )}
              </form.AppField>
              <form.AppField name="reviews.maxTotalLines">
                {(field) => (
                  <field.NumberField
                    label="Max changed lines per review"
                    min={0}
                    step={500}
                    description="Files that would go past this budget are not reviewed."
                  />
                )}
              </form.AppField>
              <form.AppField name="reviews.maxComments">
                {(field) => (
                  <field.NumberField
                    label="Max inline comments per review"
                    min={0}
                    description="Blockers and the most severe findings are posted first; the rest go in the review summary."
                  />
                )}
              </form.AppField>
            </Section>
          </fieldset>
        </TabsContent>

        <TabsContent value="agents">
          <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
            <Section title="Summaries" description="Sticky Optibot-style PR summary comments.">
              <form.AppField name="summary.auto">
                {(field) => <field.SwitchField label="Post a summary on new pull requests" />}
              </form.AppField>
              <form.AppField name="summary.level">
                {(field) => <field.SelectField label="Summary detail" options={SUMMARY_LEVELS} />}
              </form.AppField>
            </Section>

            <Section title="Agents & security" description="Automations beyond code reviews.">
              <form.AppField name="agents.reviewFixer">
                {(field) => (
                  <field.SwitchField
                    label="Review fixer"
                    description="Commit a fix when someone replies “fix this” on a review comment."
                  />
                )}
              </form.AppField>
              <form.AppField name="agents.ciFixer">
                {(field) => (
                  <field.SwitchField
                    label="CI fixer"
                    description="Push a minimal patch when a PR's workflow fails."
                  />
                )}
              </form.AppField>
              <form.AppField name="agents.maxCiFixAttempts">
                {(field) => (
                  <field.NumberField
                    label="Max CI fix attempts per PR"
                    min={1}
                    max={10}
                    description="Prevents infinite retry loops on stubborn failures."
                  />
                )}
              </form.AppField>
              <FieldSeparator />
              <form.AppField name="agents.dependencyBundler">
                {(field) => (
                  <field.SwitchField
                    label="Weekly dependency bundle"
                    description="Combine open Dependabot/Renovate PRs into a single PR every Monday."
                  />
                )}
              </form.AppField>
              <form.AppField name="agents.securityScan">
                {(field) => (
                  <field.SwitchField
                    label="Secret scanning"
                    description="Deterministic scan for tokens, private keys, and high-entropy secrets."
                  />
                )}
              </form.AppField>
            </Section>
          </fieldset>
        </TabsContent>

        <TabsContent value="code-graph">
          <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
            <Section
              title="Code graph context"
              description="Tree-sitter symbol & dependency graph injected into every review."
            >
              <form.AppField name="codeGraph.enabled">
                {(field) => (
                  <field.SwitchField
                    label="Enable code graph"
                    description="Index repositories and include callers, definitions, and related tests."
                  />
                )}
              </form.AppField>
              <form.AppField name="codeGraph.depth">
                {(field) => <field.SelectField label="Traversal depth" options={GRAPH_DEPTHS} />}
              </form.AppField>
              <form.AppField name="codeGraph.contextTokens">
                {(field) => (
                  <field.SelectField label="Context token budget" options={CONTEXT_BUDGETS} />
                )}
              </form.AppField>
            </Section>
          </fieldset>
        </TabsContent>

        <TabsContent value="policy">
          <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
            <Section
              title="Blocking findings"
              description="A finding blocks the merge only when the reviewer backed it with enough evidence. Weaker blockers are kept as warnings."
            >
              <form.AppField name="blockingEvidence">
                {(field) => (
                  <field.SelectField
                    label="Minimum evidence to block"
                    options={BLOCKING_EVIDENCE}
                  />
                )}
              </form.AppField>
            </Section>
            <Section
              title="Auto-approval"
              description="Approve pull requests the policy rates safe. Shadow mode reports the decision in the review without approving."
            >
              <form.AppField name="approval.mode">
                {(field) => <field.SelectField label="Mode" options={APPROVAL_MODES} />}
              </form.AppField>
              <form.AppField name="approval.maxRisk">
                {(field) => (
                  <field.SelectField label="Highest merge risk allowed" options={RISK_LEVELS} />
                )}
              </form.AppField>
              <form.AppField name="approval.minBlockingSeverity">
                {(field) => (
                  <field.SelectField
                    label="Open findings at or above this severity prevent approval"
                    options={SEVERITY_OPTIONS}
                  />
                )}
              </form.AppField>
              <form.AppField name="approval.maxChangedLines">
                {(field) => <field.NumberField label="Most changed lines" min={0} max={100000} />}
              </form.AppField>
              <form.AppField name="approval.neverApprovePaths">
                {(field) => (
                  <field.TagListField
                    label="Never approve changes to (globs)"
                    placeholder=".github/workflows/**"
                  />
                )}
              </form.AppField>
              <form.AppField name="approval.neverApproveAuthors">
                {(field) => (
                  <field.TagListField
                    label="Never approve pull requests from"
                    placeholder="*[bot]"
                  />
                )}
              </form.AppField>
            </Section>
          </fieldset>
        </TabsContent>

        <TabsContent value="routing">
          <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
            <Section
              title="Labels"
              description="Keep size/* and risk/* labels on reviewed pull requests."
            >
              <form.AppField name="routing.labels">
                {(field) => <field.SwitchField label="Add size and risk labels" />}
              </form.AppField>
            </Section>
            <Section
              title="Reviewers and size"
              description="On a pull request's first review, find people who know the changed code (CODEOWNERS, recent commits, and files that import it)."
            >
              <form.AppField name="routing.reviewers">
                {(field) => (
                  <field.SelectField label="Reviewer routing" options={REVIEWER_ROUTING} />
                )}
              </form.AppField>
              <form.AppField name="routing.maxReviewers">
                {(field) => (
                  <field.NumberField label="Reviewers per pull request" min={1} max={10} />
                )}
              </form.AppField>
              <form.AppField name="routing.splitNudge">
                {(field) => (
                  <field.SwitchField
                    label="Suggest splitting large pull requests"
                    description="Adds a “Consider splitting this pull request” section to the first review, listing the areas that could ship separately."
                  />
                )}
              </form.AppField>
              <form.Subscribe selector={(state) => state.values.routing.splitNudge}>
                {(splitNudge) =>
                  splitNudge ? (
                    <form.AppField name="routing.splitNudgeLines">
                      {(field) => (
                        <field.NumberField
                          label="Suggest a split above this many changed lines"
                          min={0}
                          max={100000}
                        />
                      )}
                    </form.AppField>
                  ) : null
                }
              </form.Subscribe>
            </Section>
          </fieldset>
        </TabsContent>

        <TabsContent value="security">
          <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
            <Section
              title="Dependencies"
              description="When a pull request changes a manifest or lockfile, look up the added versions."
            >
              <form.AppField name="security.dependencies">
                {(field) => (
                  <field.SwitchField
                    label="Vulnerability and malware check (OSV)"
                    description="Known advisories and malicious packages block the merge."
                  />
                )}
              </form.AppField>
              <form.AppField name="security.blockOn">
                {(field) => (
                  <field.SelectField
                    label="Block vulnerabilities at or above"
                    options={SEVERITY_OPTIONS.filter((option) => option.value !== "info")}
                  />
                )}
              </form.AppField>
              <form.AppField name="security.supplyChain">
                {(field) => (
                  <field.SwitchField
                    label="New dependency checks"
                    description="Licenses, install scripts, and look-alike names of popular packages."
                  />
                )}
              </form.AppField>
              <form.AppField name="security.licenseDeny">
                {(field) => (
                  <field.TagListField label="Denied licenses (SPDX)" placeholder="AGPL" />
                )}
              </form.AppField>
              <form.AppField name="security.licenseAllow">
                {(field) => (
                  <field.TagListField
                    label="Allowed licenses (empty = all not denied)"
                    placeholder="MIT"
                  />
                )}
              </form.AppField>
            </Section>
            <Section
              title="Infrastructure as code"
              description="Deterministic checks for Dockerfiles, Kubernetes, Terraform, and GitHub Actions."
            >
              <form.AppField name="security.iac">
                {(field) => <field.SwitchField label="Scan changed IaC files" />}
              </form.AppField>
            </Section>
          </fieldset>
        </TabsContent>

        <TabsContent value="context">
          <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
            <Section title="Instructions and research" description="Extra context reviews may use.">
              <form.AppField name="agentInstructions">
                {(field) => (
                  <field.SwitchField
                    label="Read coding-agent instructions"
                    description="Use AGENTS.md, CLAUDE.md, GEMINI.md, .cursorrules, Copilot and Cursor rules files from the repository."
                  />
                )}
              </form.AppField>
              <form.AppField name="research.mcp">
                {(field) => (
                  <field.SwitchField
                    label="Query MCP servers"
                    description="Call allowlisted tools on the MCP servers set up on the Integrations page."
                  />
                )}
              </form.AppField>
              <form.AppField name="research.webSearch">
                {(field) => (
                  <field.SwitchField
                    label="Search the web"
                    description="Look up library docs and advisories with the search provider set up on the Integrations page."
                  />
                )}
              </form.AppField>
              <form.AppField name="research.maxCalls">
                {(field) => <field.NumberField label="Most lookups per review" min={1} max={10} />}
              </form.AppField>
            </Section>
            <Section title="Memory" description="How cucabot learns rules from your team.">
              <form.AppField name="memory.requireApproval">
                {(field) => (
                  <field.SwitchField
                    label="Require approval for new rules"
                    description="Learned rules wait on the Memory page until an admin approves them."
                  />
                )}
              </form.AppField>
              <form.AppField name="memory.learnFromMissed">
                {(field) => (
                  <field.SwitchField
                    label="Learn from issues reviewers caught"
                    description="When a person's review thread is resolved, learn the rule cucabot missed."
                  />
                )}
              </form.AppField>
              <form.AppField name="memory.codeOwnerWeight">
                {(field) => (
                  <field.NumberField
                    label="Code owner weight"
                    min={1}
                    max={5}
                    description="How much more a lesson counts when a code owner of the file teaches it."
                  />
                )}
              </form.AppField>
            </Section>
          </fieldset>
        </TabsContent>
      </Tabs>
    </form>
  );
}

function SettingsPage() {
  const { installationId } = Route.useParams();
  const { repo } = Route.useSearch();
  const { queries, isAdmin } = Route.useRouteContext();
  const { data: scoped } = useSuspenseQuery(queries.settings(installationId, repo));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const activeRepo = repositories.find((candidate) => candidate.id === repo);

  return (
    <Page>
      <SettingsForm
        key={`${repo ?? "all"}-${JSON.stringify(scoped.effective.defaults ?? {})}`}
        installationId={installationId}
        repoId={activeRepo?.id}
        repoName={activeRepo === undefined ? undefined : `${activeRepo.owner}/${activeRepo.name}`}
        scoped={scoped}
        isAdmin={isAdmin}
      />
    </Page>
  );
}
