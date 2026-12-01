import { queryKeys } from "@cucabot/client";
import {
  defaultRepoConfig,
  RepoConfig,
  type ScopedSettingsView,
  type SecretName,
} from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { FieldGroup } from "@cucabot/ui/components/field";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { CheckSquare, FileText, MessageSquare, Ticket } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { ScopeSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/integrations")({
  validateSearch: ScopeSearch,
  loaderDeps: ({ search }) => ({ repo: search.repo }),
  loader: ({ context, params, deps }) =>
    context.queryClient.ensureQueryData(context.queries.settings(params.installationId, deps.repo)),
  head: () => ({ meta: [{ title: "Integrations · cucabot" }] }),
  component: IntegrationsPage,
});

const decodeConfig = Schema.decodeUnknownOption(RepoConfig);
const encodeConfig = Schema.encodeSync(RepoConfig);

const effectiveConfig = (scoped: ScopedSettingsView): RepoConfig =>
  Option.getOrElse(decodeConfig(scoped.effective.defaults ?? {}), () => defaultRepoConfig);

const secretBadge = (
  scoped: ScopedSettingsView,
  name: SecretName,
): "connected" | "inherited" | "none" => {
  if (scoped.configuredSecrets.includes(name)) {
    return "connected";
  }
  if (scoped.inheritedSecrets.includes(name)) {
    return "inherited";
  }
  return "none";
};

function IntegrationCard({
  icon,
  title,
  description,
  status,
  enabled,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly status: "connected" | "inherited" | "none";
  readonly enabled: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          {icon}
        </div>
        <div className="flex-1 space-y-1">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            {title}
            {status === "connected" ? (
              <Badge variant="outline" className="border-transparent bg-success/15 text-success">
                Connected
              </Badge>
            ) : status === "inherited" ? (
              <Badge variant="outline" className="text-xs text-muted-foreground">
                Inherited from org
              </Badge>
            ) : null}
            {enabled ? (
              <Badge variant="secondary" className="text-xs">
                Enabled
              </Badge>
            ) : null}
          </CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
      </CardHeader>
      {children}
    </Card>
  );
}

const JiraSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    enabled: Schema.Boolean,
    baseUrl: Schema.String,
    email: Schema.String,
    token: Schema.String,
  }),
);

function JiraCard({
  scoped,
  repoId,
  isAdmin,
}: {
  readonly scoped: ScopedSettingsView;
  readonly repoId: number | undefined;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const config = effectiveConfig(scoped);
  const status = secretBadge(scoped, "jira_token");
  const jira = scoped.effective.jira;

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) });

  const disconnect = useMutation({
    mutationFn: async () => {
      const { jira: _removed, ...rest } = scoped.settings;
      await api.updateSettings(installationId, rest, repoId);
      await api.deleteSecret(installationId, "jira_token", repoId);
    },
    onSuccess: async () => {
      await invalidate();
      toast.success("Jira credentials removed");
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      enabled: config.integrations.jiraValidation,
      baseUrl: jira?.baseUrl ?? "",
      email: jira?.email ?? "",
      token: "",
    },
    validators: { onChange: JiraSchema },
    onSubmit: async ({ value }) => {
      if (value.baseUrl !== "" && !/^https:\/\/\S+$/.test(value.baseUrl)) {
        toast.error("Use your https:// Jira URL");
        return;
      }
      if (value.email !== "" && !/^\S+@\S+$/.test(value.email)) {
        toast.error("Enter a valid Jira account email");
        return;
      }
      const nextConfig = encodeConfig({
        ...config,
        integrations: { ...config.integrations, jiraValidation: value.enabled },
      });
      await api.updateSettings(
        installationId,
        {
          ...scoped.settings,
          defaults: { ...scoped.settings.defaults, ...nextConfig },
          ...(value.baseUrl !== "" && value.email !== ""
            ? { jira: { baseUrl: value.baseUrl, email: value.email } }
            : {}),
        },
        repoId,
      );
      if (value.token !== "") {
        await api.putSecret(installationId, "jira_token", value.token, repoId);
      }
      await invalidate();
      toast.success("Jira settings saved");
    },
  });

  return (
    <IntegrationCard
      icon={<Ticket className="size-5" />}
      title="Jira"
      description="Validate issue keys in PR titles or branches (e.g. [ABC-123]) and link the issue status in reviews."
      status={jira !== undefined && status !== "none" ? status : "none"}
      enabled={config.integrations.jiraValidation}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="flex flex-col gap-6"
      >
        <CardContent>
          <fieldset disabled={!isAdmin} className="flex flex-col gap-4">
            <form.AppField name="enabled">
              {(field) => (
                <field.SwitchField
                  label="Validate Jira issue keys"
                  description="Include Jira issue validation in PR reviews."
                />
              )}
            </form.AppField>
            <FieldGroup className="grid gap-4 md:grid-cols-3">
              <form.AppField name="baseUrl">
                {(field) => (
                  <field.TextField
                    label="Jira URL"
                    type="url"
                    placeholder="https://acme.atlassian.net"
                  />
                )}
              </form.AppField>
              <form.AppField name="email">
                {(field) => <field.TextField label="Account email" type="email" />}
              </form.AppField>
              <form.AppField name="token">
                {(field) => (
                  <field.TextField
                    label="API token"
                    type="password"
                    placeholder={status === "none" ? "" : "•••••••• stored"}
                    description="Write-only. Leave empty to keep existing token."
                  />
                )}
              </form.AppField>
            </FieldGroup>
          </fieldset>
        </CardContent>
        <CardFooter className="justify-end gap-2 border-t pt-6">
          {status === "connected" || scoped.settings.jira !== undefined ? (
            <AdminButton
              isAdmin={isAdmin}
              type="button"
              variant="ghost"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              Disconnect
            </AdminButton>
          ) : null}
          {isAdmin ? (
            <form.AppForm>
              <form.SubmitButton label="Save Jira" />
            </form.AppForm>
          ) : null}
        </CardFooter>
      </form>
    </IntegrationCard>
  );
}

function ClickUpCard({
  scoped,
  repoId,
  isAdmin,
}: {
  readonly scoped: ScopedSettingsView;
  readonly repoId: number | undefined;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const config = effectiveConfig(scoped);
  const status = secretBadge(scoped, "clickup_token");
  const clickup = scoped.effective.clickup;

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) });

  const disconnect = useMutation({
    mutationFn: async () => {
      const { clickup: _removed, ...rest } = scoped.settings;
      await api.updateSettings(installationId, rest, repoId);
      await api.deleteSecret(installationId, "clickup_token", repoId);
    },
    onSuccess: async () => {
      await invalidate();
      toast.success("ClickUp disconnected");
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      enabled: config.integrations.clickupValidation,
      workspaceId: clickup?.workspaceId ?? "",
      listId: clickup?.listId ?? "",
      customTaskIds: clickup?.customTaskIds ?? false,
      token: "",
    },
    onSubmit: async ({ value }) => {
      const nextConfig = encodeConfig({
        ...config,
        integrations: { ...config.integrations, clickupValidation: value.enabled },
      });
      await api.updateSettings(
        installationId,
        {
          ...scoped.settings,
          defaults: { ...scoped.settings.defaults, ...nextConfig },
          clickup: {
            ...(value.workspaceId.trim() === "" ? {} : { workspaceId: value.workspaceId.trim() }),
            ...(value.listId.trim() === "" ? {} : { listId: value.listId.trim() }),
            customTaskIds: value.customTaskIds,
          },
        },
        repoId,
      );
      if (value.token.trim() !== "") {
        await api.putSecret(installationId, "clickup_token", value.token.trim(), repoId);
      }
      await invalidate();
      toast.success("ClickUp settings saved");
    },
  });

  return (
    <IntegrationCard
      icon={<CheckSquare className="size-5" />}
      title="ClickUp"
      description="Validate ClickUp tasks referenced in PR titles, descriptions, or branches (CU-id, #id, URL, or custom IDs)."
      status={status}
      enabled={config.integrations.clickupValidation}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="flex flex-col gap-6"
      >
        <CardContent>
          <fieldset disabled={!isAdmin} className="flex flex-col gap-4">
            <form.AppField name="enabled">
              {(field) => (
                <field.SwitchField
                  label="Validate ClickUp tasks"
                  description="Link referenced ClickUp tasks and status inside PR reviews."
                />
              )}
            </form.AppField>
            <FieldGroup className="grid gap-4 md:grid-cols-3">
              <form.AppField name="token">
                {(field) => (
                  <field.TextField
                    label="Personal API token"
                    type="password"
                    placeholder={status === "none" ? "pk_…" : "•••••••• stored"}
                    description="Settings → Apps → API Token in ClickUp."
                  />
                )}
              </form.AppField>
              <form.AppField name="workspaceId">
                {(field) => (
                  <field.TextField
                    label="Workspace / Team ID"
                    placeholder="Optional (needed for custom IDs)"
                  />
                )}
              </form.AppField>
              <form.AppField name="listId">
                {(field) => <field.TextField label="Default List ID" placeholder="Optional" />}
              </form.AppField>
            </FieldGroup>
            <form.AppField name="customTaskIds">
              {(field) => (
                <field.SwitchField
                  label="Support custom task IDs"
                  description="Match bracketed custom IDs like [ENG-42] in PR titles (requires Workspace ID)."
                />
              )}
            </form.AppField>
          </fieldset>
        </CardContent>
        <CardFooter className="justify-end gap-2 border-t pt-6">
          {status === "connected" || scoped.settings.clickup !== undefined ? (
            <AdminButton
              isAdmin={isAdmin}
              type="button"
              variant="ghost"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              Disconnect
            </AdminButton>
          ) : null}
          {isAdmin ? (
            <form.AppForm>
              <form.SubmitButton label="Save ClickUp" />
            </form.AppForm>
          ) : null}
        </CardFooter>
      </form>
    </IntegrationCard>
  );
}

function NotionCard({
  scoped,
  repoId,
  isAdmin,
}: {
  readonly scoped: ScopedSettingsView;
  readonly repoId: number | undefined;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const config = effectiveConfig(scoped);
  const status = secretBadge(scoped, "notion_token");
  const notion = scoped.effective.notion;

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) });

  const disconnect = useMutation({
    mutationFn: async () => {
      const { notion: _removed, ...rest } = scoped.settings;
      await api.updateSettings(installationId, rest, repoId);
      await api.deleteSecret(installationId, "notion_token", repoId);
    },
    onSuccess: async () => {
      await invalidate();
      toast.success("Notion disconnected");
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      enabled: config.integrations.notionSync,
      databaseId: notion?.databaseId ?? "",
      token: "",
    },
    onSubmit: async ({ value }) => {
      const nextConfig = encodeConfig({
        ...config,
        integrations: { ...config.integrations, notionSync: value.enabled },
      });
      await api.updateSettings(
        installationId,
        {
          ...scoped.settings,
          defaults: { ...scoped.settings.defaults, ...nextConfig },
          ...(value.databaseId.trim() === ""
            ? {}
            : { notion: { databaseId: value.databaseId.trim() } }),
        },
        repoId,
      );
      if (value.token.trim() !== "") {
        await api.putSecret(installationId, "notion_token", value.token.trim(), repoId);
      }
      await invalidate();
      toast.success("Notion settings saved");
    },
  });

  return (
    <IntegrationCard
      icon={<FileText className="size-5" />}
      title="Notion"
      description="Resolve linked Notion specs in PR descriptions and log PR summaries into a Notion database."
      status={status}
      enabled={config.integrations.notionSync}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="flex flex-col gap-6"
      >
        <CardContent>
          <fieldset disabled={!isAdmin} className="flex flex-col gap-4">
            <form.AppField name="enabled">
              {(field) => (
                <field.SwitchField
                  label="Enable Notion sync & spec links"
                  description="Link referenced Notion pages in reviews and write PR summaries to your database."
                />
              )}
            </form.AppField>
            <FieldGroup className="grid gap-4 md:grid-cols-2">
              <form.AppField name="token">
                {(field) => (
                  <field.TextField
                    label="Internal integration secret"
                    type="password"
                    placeholder={status === "none" ? "ntn_…" : "•••••••• stored"}
                    description="Share your database/pages with this Notion integration."
                  />
                )}
              </form.AppField>
              <form.AppField name="databaseId">
                {(field) => (
                  <field.TextField
                    label="Database ID"
                    placeholder="32-character ID from the database URL"
                    description="Optional — required to auto-log PR summaries into Notion."
                  />
                )}
              </form.AppField>
            </FieldGroup>
          </fieldset>
        </CardContent>
        <CardFooter className="justify-end gap-2 border-t pt-6">
          {status === "connected" || scoped.settings.notion !== undefined ? (
            <AdminButton
              isAdmin={isAdmin}
              type="button"
              variant="ghost"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              Disconnect
            </AdminButton>
          ) : null}
          {isAdmin ? (
            <form.AppForm>
              <form.SubmitButton label="Save Notion" />
            </form.AppForm>
          ) : null}
        </CardFooter>
      </form>
    </IntegrationCard>
  );
}

function SlackCard({
  scoped,
  repoId,
  isAdmin,
}: {
  readonly scoped: ScopedSettingsView;
  readonly repoId: number | undefined;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const config = effectiveConfig(scoped);
  const status = secretBadge(scoped, "slack_webhook_url");

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) });

  const remove = useMutation({
    mutationFn: () => api.deleteSecret(installationId, "slack_webhook_url", repoId),
    onSuccess: async () => {
      await invalidate();
      toast.success("Slack webhook removed");
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      enabled: config.integrations.slackDigest,
      webhookUrl: "",
    },
    onSubmit: async ({ value, formApi }) => {
      if (value.webhookUrl !== "" && !/^https:\/\/hooks\.slack\.com\/\S+$/.test(value.webhookUrl)) {
        toast.error("Use a Slack incoming webhook URL (https://hooks.slack.com/...)");
        return;
      }
      const nextConfig = encodeConfig({
        ...config,
        integrations: { ...config.integrations, slackDigest: value.enabled },
      });
      await api.updateSettings(
        installationId,
        {
          ...scoped.settings,
          defaults: { ...scoped.settings.defaults, ...nextConfig },
        },
        repoId,
      );
      if (value.webhookUrl !== "") {
        await api.putSecret(installationId, "slack_webhook_url", value.webhookUrl, repoId);
        formApi.setFieldValue("webhookUrl", "");
      }
      await invalidate();
      toast.success("Slack settings saved");
    },
  });

  return (
    <IntegrationCard
      icon={<MessageSquare className="size-5" />}
      title="Slack"
      description="Weekly digest of reviews, cycle time, and agent activity every Monday at 09:00 UTC."
      status={status}
      enabled={config.integrations.slackDigest}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="flex flex-col gap-6"
      >
        <CardContent>
          <fieldset disabled={!isAdmin} className="flex flex-col gap-4">
            <form.AppField name="enabled">
              {(field) => (
                <field.SwitchField
                  label="Weekly Slack digest"
                  description="Send a summary report every Monday morning."
                />
              )}
            </form.AppField>
            <form.AppField name="webhookUrl">
              {(field) => (
                <field.TextField
                  label="Incoming webhook URL"
                  type="password"
                  placeholder={
                    status === "none" ? "https://hooks.slack.com/services/…" : "•••••••• stored"
                  }
                  description="Stored encrypted and write-only. Leave empty to keep existing webhook."
                />
              )}
            </form.AppField>
          </fieldset>
        </CardContent>
        <CardFooter className="justify-end gap-2 border-t pt-6">
          {status === "connected" ? (
            <AdminButton
              isAdmin={isAdmin}
              type="button"
              variant="ghost"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Remove webhook
            </AdminButton>
          ) : null}
          {isAdmin ? (
            <form.AppForm>
              <form.SubmitButton label="Save Slack" />
            </form.AppForm>
          ) : null}
        </CardFooter>
      </form>
    </IntegrationCard>
  );
}

function IntegrationsPage() {
  const { installationId } = Route.useParams();
  const { repo } = Route.useSearch();
  const { queries, isAdmin } = Route.useRouteContext();
  const { data: scoped } = useSuspenseQuery(queries.settings(installationId, repo));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const activeRepo = repositories.find((candidate) => candidate.id === repo);
  const scopeKey = `${repo ?? "all"}-${JSON.stringify(scoped.effective)}-${scoped.configuredSecrets.join(",")}`;

  return (
    <Page>
      <PageHeader
        title="Integrations"
        description={
          activeRepo === undefined
            ? "Connect Jira, ClickUp, Notion, and Slack across all repositories. Secrets are encrypted at rest."
            : `Integration overrides for ${activeRepo.owner}/${activeRepo.name}. Unset credentials inherit from the organization.`
        }
      />
      <JiraCard
        key={`jira-${scopeKey}`}
        scoped={scoped}
        repoId={activeRepo?.id}
        isAdmin={isAdmin}
      />
      <ClickUpCard
        key={`clickup-${scopeKey}`}
        scoped={scoped}
        repoId={activeRepo?.id}
        isAdmin={isAdmin}
      />
      <NotionCard
        key={`notion-${scopeKey}`}
        scoped={scoped}
        repoId={activeRepo?.id}
        isAdmin={isAdmin}
      />
      <SlackCard
        key={`slack-${scopeKey}`}
        scoped={scoped}
        repoId={activeRepo?.id}
        isAdmin={isAdmin}
      />
    </Page>
  );
}
