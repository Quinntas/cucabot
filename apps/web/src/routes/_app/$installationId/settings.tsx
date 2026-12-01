import { queryKeys } from "@cucabot/client";
import { defaultRepoConfig, type InstallationSettings, RepoConfig } from "@cucabot/contract";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { FieldGroup, FieldSeparator } from "@cucabot/ui/components/field";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { splitList, useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";

export const Route = createFileRoute("/_app/$installationId/settings")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.settings(params.installationId)),
  head: () => ({ meta: [{ title: "Settings · cucabot" }] }),
  component: SettingsPage,
});

const decodeConfig = Schema.decodeUnknownOption(RepoConfig);
const encodeConfig = Schema.encodeSync(RepoConfig);

/** Pure: effective org defaults (stored layer decoded onto the built-in defaults). */
const currentDefaults = (settings: InstallationSettings): RepoConfig =>
  Option.getOrElse(decodeConfig(settings.defaults ?? {}), () => defaultRepoConfig);

const SENSITIVITY = [
  { value: "low", label: "Low — only critical and high-confidence issues" },
  { value: "medium", label: "Medium — bugs, security, performance (recommended)" },
  { value: "high", label: "High — everything, including style" },
];

const SUMMARY_LEVELS = [
  { value: "detailed", label: "Detailed — walkthrough, risks, testing" },
  { value: "basic", label: "Basic — overview and risks" },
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

function SettingsPage() {
  const { installationId } = Route.useParams();
  const { queries, api, isAdmin } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const { data: settings } = useSuspenseQuery(queries.settings(installationId));
  const config = currentDefaults(settings);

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
        sensitivity: config.reviews.sensitivity,
        skipFiles: config.reviews.skipFiles.join("\n"),
        excludedLabels: config.reviews.excludedLabels.join("\n"),
        excludedUsers: config.reviews.excludedUsers.join("\n"),
      },
      summary: { auto: config.summary.auto, level: config.summary.level },
      agents: {
        ciFixer: config.agents.ciFixer,
        reviewFixer: config.agents.reviewFixer,
        dependencyBundler: config.agents.dependencyBundler,
        securityScan: config.agents.securityScan,
      },
      integrations: {
        jiraValidation: config.integrations.jiraValidation,
        slackDigest: config.integrations.slackDigest,
      },
      models: { review: config.models.review ?? "", fast: config.models.fast ?? "" },
    },
    onSubmit: async ({ value }) => {
      const next = decodeConfig({
        ...config,
        reviews: {
          ...config.reviews,
          ...value.reviews,
          skipFiles: splitList(value.reviews.skipFiles),
          excludedLabels: splitList(value.reviews.excludedLabels),
          excludedUsers: splitList(value.reviews.excludedUsers),
        },
        summary: value.summary,
        agents: { ...config.agents, ...value.agents },
        integrations: value.integrations,
        models: {
          ...(value.models.review === "" ? {} : { review: value.models.review }),
          ...(value.models.fast === "" ? {} : { fast: value.models.fast }),
        },
      });
      if (Option.isNone(next)) {
        toast.error("Some settings are invalid");
        return;
      }
      await api.updateSettings(installationId, {
        ...settings,
        defaults: { ...settings.defaults, ...encodeConfig(next.value) },
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.settings(installationId) });
      toast.success("Review defaults saved");
    },
  });

  return (
    <Page>
      <form
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <PageHeader
          title="Settings"
          description="Organization-wide review defaults. A repository's .cucabot.json overrides any of these."
          actions={
            isAdmin ? (
              <form.AppForm>
                <form.SubmitButton label="Save defaults" />
              </form.AppForm>
            ) : undefined
          }
        />
        <fieldset disabled={!isAdmin} className="grid gap-6 lg:grid-cols-2">
          <Section
            title="Automatic reviews"
            description="When cucabot reviews without being asked."
          >
            <form.AppField name="reviews.auto">
              {(field) => <field.SwitchField label="Review new pull requests" />}
            </form.AppField>
            <form.AppField name="reviews.onPush">
              {(field) => (
                <field.SwitchField
                  label="Review new pushes"
                  description="Only the changes since the last review."
                />
              )}
            </form.AppField>
            <form.AppField name="reviews.onDraft">
              {(field) => <field.SwitchField label="Review drafts" />}
            </form.AppField>
            <form.AppField name="reviews.afterWorkflow">
              {(field) => (
                <field.SwitchField
                  label="Wait for CI"
                  description="Review only after a successful workflow run."
                />
              )}
            </form.AppField>
          </Section>

          <Section title="Review output" description="How findings are posted.">
            <form.AppField name="reviews.sensitivity">
              {(field) => <field.SelectField label="Sensitivity" options={SENSITIVITY} />}
            </form.AppField>
            <form.AppField name="reviews.codeSuggestions">
              {(field) => <field.SwitchField label="Committable suggestions" />}
            </form.AppField>
            <form.AppField name="reviews.outsideDiffComments">
              {(field) => <field.SwitchField label="Comment on issues outside the diff" />}
            </form.AppField>
            <form.AppField name="reviews.suppressRepeated">
              {(field) => <field.SwitchField label="Collapse previously raised issues" />}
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

          <Section title="Scope" description="What cucabot ignores. One entry per line.">
            <form.AppField name="reviews.skipFiles">
              {(field) => (
                <field.TextareaField label="Skip files (globs)" placeholder={"docs/**\n*.snap"} />
              )}
            </form.AppField>
            <form.AppField name="reviews.excludedLabels">
              {(field) => (
                <field.TextareaField label="Excluded labels" placeholder="wontfix" rows={2} />
              )}
            </form.AppField>
            <form.AppField name="reviews.excludedUsers">
              {(field) => (
                <field.TextareaField
                  label="Excluded authors"
                  placeholder="renovate[bot]"
                  rows={2}
                />
              )}
            </form.AppField>
          </Section>

          <Section title="Summaries & models" description="PR summaries and model overrides.">
            <form.AppField name="summary.auto">
              {(field) => <field.SwitchField label="Post a summary on new pull requests" />}
            </form.AppField>
            <form.AppField name="summary.level">
              {(field) => <field.SelectField label="Summary detail" options={SUMMARY_LEVELS} />}
            </form.AppField>
            <form.AppField name="models.review">
              {(field) => (
                <field.TextField
                  label="Review model override"
                  placeholder="anthropic:model-name"
                  description="provider:model, or empty to use the default credential."
                />
              )}
            </form.AppField>
            <form.AppField name="models.fast">
              {(field) => <field.TextField label="Fast model override" />}
            </form.AppField>
          </Section>

          <Section title="Agents" description="Automations beyond reviews.">
            <form.AppField name="agents.reviewFixer">
              {(field) => (
                <field.SwitchField
                  label="Review fixer"
                  description="Commit a fix when someone replies “fix this”."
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
            <form.AppField name="agents.dependencyBundler">
              {(field) => (
                <field.SwitchField
                  label="Weekly dependency bundle"
                  description="Merge Dependabot/Renovate PRs into one."
                />
              )}
            </form.AppField>
            <form.AppField name="agents.securityScan">
              {(field) => <field.SwitchField label="Secret scanning" />}
            </form.AppField>
          </Section>

          <Section title="Integrations" description="Turn on connected integrations for reviews.">
            <form.AppField name="integrations.jiraValidation">
              {(field) => <field.SwitchField label="Validate Jira issue keys" />}
            </form.AppField>
            <form.AppField name="integrations.slackDigest">
              {(field) => <field.SwitchField label="Weekly Slack digest" />}
            </form.AppField>
          </Section>
        </fieldset>
      </form>
    </Page>
  );
}
