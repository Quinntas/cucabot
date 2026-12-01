import { queryKeys } from "@cucabot/client";
import type { InstallationSettings } from "@cucabot/contract";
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
import { Schema } from "effect";
import { MessageSquare, Ticket } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";

export const Route = createFileRoute("/_app/$installationId/integrations")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.settings(params.installationId)),
  head: () => ({ meta: [{ title: "Integrations · cucabot" }] }),
  component: IntegrationsPage,
});

function IntegrationCard({
  icon,
  title,
  description,
  connected,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly connected: boolean | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          {icon}
        </div>
        <div className="flex-1 space-y-1">
          <CardTitle className="flex items-center gap-2 text-base">
            {title}
            {connected === true ? (
              <Badge variant="outline" className="border-transparent bg-success/15 text-success">
                Connected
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
    baseUrl: Schema.String.check(
      Schema.isPattern(/^https:\/\/\S+$/, { message: "Use your https:// Jira URL" }),
    ),
    email: Schema.String.check(Schema.isPattern(/^\S+@\S+$/, { message: "Enter an email" })),
    token: Schema.String,
  }),
);

function JiraCard({
  settings,
  isAdmin,
}: {
  readonly settings: InstallationSettings;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.settings(installationId) });
  const disconnect = useMutation({
    mutationFn: async () => {
      const { jira: _removed, ...rest } = settings;
      await api.updateSettings(installationId, rest);
      await api.deleteSecret(installationId, "jira_token");
    },
    onSuccess: async () => {
      await invalidate();
      toast.success("Jira disconnected");
    },
    onError: (error) => toast.error(error.message),
  });
  const form = useAppForm({
    defaultValues: {
      baseUrl: settings.jira?.baseUrl ?? "",
      email: settings.jira?.email ?? "",
      token: "",
    },
    validators: { onChange: JiraSchema },
    onSubmit: async ({ value }) => {
      if (settings.jira === undefined && value.token === "") {
        toast.error("Add an API token to connect Jira");
        return;
      }
      await api.updateSettings(installationId, {
        ...settings,
        jira: { baseUrl: value.baseUrl, email: value.email },
      });
      if (value.token !== "") {
        await api.putSecret(installationId, "jira_token", value.token);
      }
      await invalidate();
      toast.success("Jira saved");
    },
  });

  return (
    <IntegrationCard
      icon={<Ticket className="size-5" />}
      title="Jira"
      description="Validate the issue key in PR titles or branches (e.g. [ABC-123]) and link the issue in reviews."
      connected={settings.jira !== undefined}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="flex flex-col gap-6"
      >
        <CardContent>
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
                  placeholder={settings.jira === undefined ? "" : "•••••••• stored"}
                  description="Write-only. Leave empty to keep the stored token."
                />
              )}
            </form.AppField>
          </FieldGroup>
        </CardContent>
        <CardFooter className="justify-end gap-2 border-t pt-6">
          {settings.jira === undefined ? null : (
            <AdminButton
              isAdmin={isAdmin}
              type="button"
              variant="ghost"
              disabled={disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              Disconnect
            </AdminButton>
          )}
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

const SlackSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    webhookUrl: Schema.String.check(
      Schema.isPattern(/^https:\/\/hooks\.slack\.com\/\S+$/, {
        message: "Use a Slack incoming webhook URL",
      }),
    ),
  }),
);

function SlackCard({ isAdmin }: { readonly isAdmin: boolean }) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const remove = useMutation({
    mutationFn: () => api.deleteSecret(installationId, "slack_webhook_url"),
    onSuccess: () => toast.success("Slack webhook removed"),
    onError: (error) => toast.error(error.message),
  });
  const form = useAppForm({
    defaultValues: { webhookUrl: "" },
    validators: { onChange: SlackSchema },
    onSubmit: async ({ value, formApi }) => {
      await api.putSecret(installationId, "slack_webhook_url", value.webhookUrl);
      formApi.reset();
      toast.success("Slack webhook saved");
    },
  });

  return (
    <IntegrationCard
      icon={<MessageSquare className="size-5" />}
      title="Slack"
      description="A weekly digest of reviews, cycle time and agent activity, every Monday at 09:00 UTC."
      connected={undefined}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="flex flex-col gap-6"
      >
        <CardContent>
          <form.AppField name="webhookUrl">
            {(field) => (
              <field.TextField
                label="Incoming webhook URL"
                type="password"
                placeholder="https://hooks.slack.com/services/…"
                description="Stored encrypted and write-only. Enable “Slack digest” in Settings."
              />
            )}
          </form.AppField>
        </CardContent>
        <CardFooter className="justify-end gap-2 border-t pt-6">
          <AdminButton
            isAdmin={isAdmin}
            type="button"
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
          >
            Remove webhook
          </AdminButton>
          {isAdmin ? (
            <form.AppForm>
              <form.SubmitButton label="Save webhook" />
            </form.AppForm>
          ) : null}
        </CardFooter>
      </form>
    </IntegrationCard>
  );
}

function IntegrationsPage() {
  const { installationId } = Route.useParams();
  const { queries, isAdmin } = Route.useRouteContext();
  const { data: settings } = useSuspenseQuery(queries.settings(installationId));
  return (
    <Page>
      <PageHeader
        title="Integrations"
        description="Connect the tools around your pull requests. Secrets are encrypted at rest and never returned by the API."
      />
      <JiraCard settings={settings} isAdmin={isAdmin} />
      <SlackCard isAdmin={isAdmin} />
    </Page>
  );
}
