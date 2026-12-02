import { queryKeys } from "@cucabot/client";
import {
  defaultRepoConfig,
  RepoConfig,
  type ScopedSettingsView,
  type SecretName,
} from "@cucabot/contract";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@cucabot/ui/components/dialog";
import { FieldGroup } from "@cucabot/ui/components/field";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { ArrowRight, Settings2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { FeatureLockBadge } from "#components/billing-banner";
import { useAppForm } from "#components/form";
import { ClickUpIcon, JiraIcon, NotionIcon, SlackIcon } from "#components/integration-icons";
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

type IntegrationId = "jira" | "clickup" | "notion" | "slack";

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

function IntegrationBlockCard({
  icon,
  title,
  description,
  status,
  enabled,
  meta,
  lockBadge,
  onOpen,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly status: "connected" | "inherited" | "none";
  readonly enabled: boolean;
  readonly meta?: string;
  readonly lockBadge?: ReactNode;
  readonly onOpen: () => void;
}) {
  const isActive = enabled && status !== "none";
  return (
    <Card
      onClick={onOpen}
      className="group cursor-pointer justify-between transition-colors hover:border-foreground/30 hover:bg-accent/20"
    >
      <CardHeader className="gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
            {icon}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {lockBadge}
            {isActive ? (
              <Badge variant="outline" className="border-transparent bg-success/15 text-success">
                Enabled
              </Badge>
            ) : status === "connected" ? (
              <Badge variant="outline">Configured</Badge>
            ) : status === "inherited" ? (
              <Badge variant="outline" className="text-muted-foreground">
                Inherited
              </Badge>
            ) : (
              <Badge variant="secondary" className="text-muted-foreground">
                Not connected
              </Badge>
            )}
          </div>
        </div>
        <div className="space-y-1">
          <CardTitle className="text-base">{title}</CardTitle>
          <CardDescription className="line-clamp-2">{description}</CardDescription>
        </div>
      </CardHeader>
      {meta === undefined ? null : (
        <CardContent className="pt-0">
          <p className="truncate font-mono text-xs text-muted-foreground">{meta}</p>
        </CardContent>
      )}
      <CardFooter className="justify-between border-t pt-4">
        <span className="text-xs text-muted-foreground">
          {isActive ? "Active on reviews" : "Click to configure"}
        </span>
        <Button
          type="button"
          size="sm"
          variant={isActive ? "outline" : "default"}
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
        >
          {isActive || status !== "none" ? (
            <>
              <Settings2 className="size-3.5" />
              Configure
            </>
          ) : (
            <>
              Enable
              <ArrowRight className="size-3.5" />
            </>
          )}
        </Button>
      </CardFooter>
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

function JiraDialog({
  scoped,
  repoId,
  isAdmin,
  onClose,
}: {
  readonly scoped: ScopedSettingsView;
  readonly repoId: number | undefined;
  readonly isAdmin: boolean;
  readonly onClose: () => void;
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
      const nextConfig = encodeConfig({
        ...config,
        integrations: { ...config.integrations, jiraValidation: false },
      });
      await api.updateSettings(
        installationId,
        { ...rest, defaults: { ...rest.defaults, ...nextConfig } },
        repoId,
      );
      await api.deleteSecret(installationId, "jira_token", repoId);
    },
    onSuccess: async () => {
      await invalidate();
      toast.success("Jira disconnected");
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      enabled: status === "none" ? true : config.integrations.jiraValidation,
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
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <JiraIcon className="size-4" />
            Jira integration
          </DialogTitle>
          <DialogDescription>
            Validate issue keys in PR titles or branches (e.g. [ABC-123]) and surface status in
            reviews.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <fieldset disabled={!isAdmin} className="flex flex-col gap-4">
            <FieldGroup>
              <form.AppField name="enabled">
                {(field) => (
                  <field.SwitchField
                    label="Enable Jira validation"
                    description="Check PR titles and branches for Jira issue keys."
                  />
                )}
              </form.AppField>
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
                    description="Stored encrypted and write-only. Leave empty to keep existing token."
                  />
                )}
              </form.AppField>
            </FieldGroup>
          </fieldset>
          <DialogFooter className="mt-6">
            {status === "connected" || scoped.settings.jira !== undefined ? (
              <AdminButton
                isAdmin={isAdmin}
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate()}
              >
                Disconnect
              </AdminButton>
            ) : null}
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {isAdmin ? (
              <form.AppForm>
                <form.SubmitButton label="Save Jira" />
              </form.AppForm>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ClickUpDialog({
  scoped,
  repoId,
  isAdmin,
  onClose,
}: {
  readonly scoped: ScopedSettingsView;
  readonly repoId: number | undefined;
  readonly isAdmin: boolean;
  readonly onClose: () => void;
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
      const nextConfig = encodeConfig({
        ...config,
        integrations: { ...config.integrations, clickupValidation: false },
      });
      await api.updateSettings(
        installationId,
        { ...rest, defaults: { ...rest.defaults, ...nextConfig } },
        repoId,
      );
      await api.deleteSecret(installationId, "clickup_token", repoId);
    },
    onSuccess: async () => {
      await invalidate();
      toast.success("ClickUp disconnected");
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      enabled: status === "none" ? true : config.integrations.clickupValidation,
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
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ClickUpIcon className="size-4" />
            ClickUp integration
          </DialogTitle>
          <DialogDescription>
            Validate ClickUp tasks referenced in PR titles, descriptions, or branches (CU-id, #id,
            URL, or custom IDs).
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <fieldset disabled={!isAdmin} className="flex flex-col gap-4">
            <FieldGroup>
              <form.AppField name="enabled">
                {(field) => (
                  <field.SwitchField
                    label="Enable ClickUp validation"
                    description="Link referenced ClickUp tasks and status inside PR reviews."
                  />
                )}
              </form.AppField>
              <form.AppField name="token">
                {(field) => (
                  <field.TextField
                    label="Personal API token"
                    type="password"
                    placeholder={status === "none" ? "pk_…" : "•••••••• stored"}
                    description="ClickUp → Settings → Apps → API Token."
                  />
                )}
              </form.AppField>
              <div className="grid gap-4 sm:grid-cols-2">
                <form.AppField name="workspaceId">
                  {(field) => (
                    <field.TextField
                      label="Workspace / Team ID"
                      placeholder="Optional (for custom IDs)"
                    />
                  )}
                </form.AppField>
                <form.AppField name="listId">
                  {(field) => <field.TextField label="Default List ID" placeholder="Optional" />}
                </form.AppField>
              </div>
              <form.AppField name="customTaskIds">
                {(field) => (
                  <field.SwitchField
                    label="Support custom task IDs"
                    description="Match bracketed custom IDs like [ENG-42] in PR titles (requires Workspace ID)."
                  />
                )}
              </form.AppField>
            </FieldGroup>
          </fieldset>
          <DialogFooter className="mt-6">
            {status === "connected" || scoped.settings.clickup !== undefined ? (
              <AdminButton
                isAdmin={isAdmin}
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate()}
              >
                Disconnect
              </AdminButton>
            ) : null}
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {isAdmin ? (
              <form.AppForm>
                <form.SubmitButton label="Save ClickUp" />
              </form.AppForm>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NotionDialog({
  scoped,
  repoId,
  isAdmin,
  onClose,
}: {
  readonly scoped: ScopedSettingsView;
  readonly repoId: number | undefined;
  readonly isAdmin: boolean;
  readonly onClose: () => void;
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
      const nextConfig = encodeConfig({
        ...config,
        integrations: { ...config.integrations, notionSync: false },
      });
      await api.updateSettings(
        installationId,
        { ...rest, defaults: { ...rest.defaults, ...nextConfig } },
        repoId,
      );
      await api.deleteSecret(installationId, "notion_token", repoId);
    },
    onSuccess: async () => {
      await invalidate();
      toast.success("Notion disconnected");
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      enabled: status === "none" ? true : config.integrations.notionSync,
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
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <NotionIcon className="size-4" />
            Notion integration
          </DialogTitle>
          <DialogDescription>
            Resolve linked Notion specs in PR descriptions and log PR summaries into a Notion
            database.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <fieldset disabled={!isAdmin} className="flex flex-col gap-4">
            <FieldGroup>
              <form.AppField name="enabled">
                {(field) => (
                  <field.SwitchField
                    label="Enable Notion sync & spec links"
                    description="Link referenced Notion pages in reviews and write PR summaries to your database."
                  />
                )}
              </form.AppField>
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
          <DialogFooter className="mt-6">
            {status === "connected" || scoped.settings.notion !== undefined ? (
              <AdminButton
                isAdmin={isAdmin}
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={disconnect.isPending}
                onClick={() => disconnect.mutate()}
              >
                Disconnect
              </AdminButton>
            ) : null}
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {isAdmin ? (
              <form.AppForm>
                <form.SubmitButton label="Save Notion" />
              </form.AppForm>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SlackDialog({
  scoped,
  repoId,
  isAdmin,
  onClose,
}: {
  readonly scoped: ScopedSettingsView;
  readonly repoId: number | undefined;
  readonly isAdmin: boolean;
  readonly onClose: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const config = effectiveConfig(scoped);
  const status = secretBadge(scoped, "slack_webhook_url");

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) });

  const remove = useMutation({
    mutationFn: async () => {
      const nextConfig = encodeConfig({
        ...config,
        integrations: { ...config.integrations, slackDigest: false },
      });
      await api.updateSettings(
        installationId,
        {
          ...scoped.settings,
          defaults: { ...scoped.settings.defaults, ...nextConfig },
        },
        repoId,
      );
      await api.deleteSecret(installationId, "slack_webhook_url", repoId);
    },
    onSuccess: async () => {
      await invalidate();
      toast.success("Slack webhook removed");
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  const form = useAppForm({
    defaultValues: {
      enabled: status === "none" ? true : config.integrations.slackDigest,
      webhookUrl: "",
    },
    onSubmit: async ({ value }) => {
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
      }
      await invalidate();
      toast.success("Slack settings saved");
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SlackIcon className="size-4" />
            Slack integration
          </DialogTitle>
          <DialogDescription>
            Send a weekly digest of reviews, cycle time, and agent activity every Monday at 09:00
            UTC.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <fieldset disabled={!isAdmin} className="flex flex-col gap-4">
            <FieldGroup>
              <form.AppField name="enabled">
                {(field) => (
                  <field.SwitchField
                    label="Enable weekly Slack digest"
                    description="Post a summary report every Monday morning."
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
            </FieldGroup>
          </fieldset>
          <DialogFooter className="mt-6">
            {status === "connected" ? (
              <AdminButton
                isAdmin={isAdmin}
                type="button"
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
              >
                Disconnect
              </AdminButton>
            ) : null}
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            {isAdmin ? (
              <form.AppForm>
                <form.SubmitButton label="Save Slack" />
              </form.AppForm>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function IntegrationsPage() {
  const { installationId } = Route.useParams();
  const { repo } = Route.useSearch();
  const { queries, isAdmin } = Route.useRouteContext();
  const { data: scoped } = useSuspenseQuery(queries.settings(installationId, repo));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const { data: billing } = useSuspenseQuery(queries.billing(installationId));
  const activeRepo = repositories.find((candidate) => candidate.id === repo);
  const [activeDialog, setActiveDialog] = useState<IntegrationId | null>(null);

  const config = effectiveConfig(scoped);
  const jiraStatus =
    scoped.effective.jira !== undefined ? secretBadge(scoped, "jira_token") : "none";
  const clickupStatus = secretBadge(scoped, "clickup_token");
  const notionStatus = secretBadge(scoped, "notion_token");
  const slackStatus = secretBadge(scoped, "slack_webhook_url");

  return (
    <Page>
      <PageHeader
        title="Integrations"
        description={
          activeRepo === undefined
            ? "Click any integration card to connect credentials and enable it across all repositories."
            : `Integration overrides for ${activeRepo.owner}/${activeRepo.name}. Unset credentials inherit from the organization.`
        }
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <IntegrationBlockCard
          icon={<JiraIcon className="size-5" />}
          title="Jira"
          description="Validate issue keys in PR titles or branches (e.g. [ABC-123]) and link issue status in reviews."
          status={jiraStatus}
          enabled={config.integrations.jiraValidation}
          lockBadge={
            billing.features.jiraIntegration ? undefined : (
              <FeatureLockBadge installationId={installationId} requiredTier="pro" />
            )
          }
          {...(scoped.effective.jira?.baseUrl === undefined
            ? {}
            : { meta: scoped.effective.jira.baseUrl })}
          onOpen={() => setActiveDialog("jira")}
        />
        <IntegrationBlockCard
          icon={<ClickUpIcon className="size-5" />}
          title="ClickUp"
          description="Validate ClickUp tasks referenced in PR titles, descriptions, or branches (CU-id, #id, URL, or custom IDs)."
          status={clickupStatus}
          enabled={config.integrations.clickupValidation}
          lockBadge={
            billing.features.clickupIntegration ? undefined : (
              <FeatureLockBadge installationId={installationId} requiredTier="pro" />
            )
          }
          {...(scoped.effective.clickup?.workspaceId === undefined
            ? {}
            : { meta: `Workspace ${scoped.effective.clickup.workspaceId}` })}
          onOpen={() => setActiveDialog("clickup")}
        />
        <IntegrationBlockCard
          icon={<NotionIcon className="size-5" />}
          title="Notion"
          description="Resolve linked Notion specs in PR descriptions and sync PR summaries into a Notion database."
          status={notionStatus}
          enabled={config.integrations.notionSync}
          lockBadge={
            billing.features.notionIntegration ? undefined : (
              <FeatureLockBadge installationId={installationId} requiredTier="pro" />
            )
          }
          {...(scoped.effective.notion?.databaseId === undefined
            ? {}
            : { meta: `Database ${scoped.effective.notion.databaseId}` })}
          onOpen={() => setActiveDialog("notion")}
        />
        <IntegrationBlockCard
          icon={<SlackIcon className="size-5" />}
          title="Slack"
          description="Post a weekly digest of reviews, cycle time, and agent activity every Monday at 09:00 UTC."
          status={slackStatus}
          enabled={config.integrations.slackDigest}
          lockBadge={
            billing.features.slackDigest ? undefined : (
              <FeatureLockBadge installationId={installationId} requiredTier="plus" />
            )
          }
          {...(slackStatus === "none" ? {} : { meta: "Mondays · 09:00 UTC" })}
          onOpen={() => setActiveDialog("slack")}
        />
      </div>

      {activeDialog === "jira" ? (
        <JiraDialog
          scoped={scoped}
          repoId={activeRepo?.id}
          isAdmin={isAdmin}
          onClose={() => setActiveDialog(null)}
        />
      ) : null}
      {activeDialog === "clickup" ? (
        <ClickUpDialog
          scoped={scoped}
          repoId={activeRepo?.id}
          isAdmin={isAdmin}
          onClose={() => setActiveDialog(null)}
        />
      ) : null}
      {activeDialog === "notion" ? (
        <NotionDialog
          scoped={scoped}
          repoId={activeRepo?.id}
          isAdmin={isAdmin}
          onClose={() => setActiveDialog(null)}
        />
      ) : null}
      {activeDialog === "slack" ? (
        <SlackDialog
          scoped={scoped}
          repoId={activeRepo?.id}
          isAdmin={isAdmin}
          onClose={() => setActiveDialog(null)}
        />
      ) : null}
    </Page>
  );
}
