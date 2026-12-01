import { queryKeys } from "@cucabot/client";
import type { InstallationSettings, SharedRuleMode, SharedRuleView } from "@cucabot/contract";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@cucabot/ui/components/card";
import { FieldGroup } from "@cucabot/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";
import { BookText, RefreshCw } from "lucide-react";
import { useMemo } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/guidelines")({
  loader: ({ context, params }) =>
    Promise.all([
      context.queryClient.ensureQueryData(context.queries.settings(params.installationId)),
      context.queryClient.ensureQueryData(context.queries.sharedRules(params.installationId)),
    ]),
  head: () => ({ meta: [{ title: "Guidelines · cucabot" }] }),
  component: GuidelinesPage,
});

const MODES: ReadonlyArray<{ readonly value: SharedRuleMode; readonly label: string }> = [
  { value: "pick", label: "cucabot picks" },
  { value: "owner", label: "Always apply" },
  { value: "excluded", label: "Excluded" },
];

function useInvalidate() {
  const { installationId } = Route.useParams();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queryKeys.installation(installationId) });
}

function RuleModeSelect({
  rule,
  isAdmin,
}: {
  readonly rule: SharedRuleView;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidate();
  const setMode = useMutation({
    mutationFn: (mode: SharedRuleMode) =>
      api.setSharedRuleMode(installationId, { path: rule.path, mode }),
    onSuccess: invalidate,
    onError: (error) => toast.error(error.message),
  });
  return (
    <Select
      value={rule.mode}
      disabled={!isAdmin || setMode.isPending}
      onValueChange={(value) => {
        const mode = MODES.find((option) => option.value === value);
        if (mode !== undefined) {
          setMode.mutate(mode.value);
        }
      }}
    >
      <SelectTrigger size="sm" className="w-40" aria-label={`Mode for ${rule.title}`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {MODES.map((mode) => (
          <SelectItem key={mode.value} value={mode.value}>
            {mode.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const helper = createColumnHelper<DataTableFeatures, SharedRuleView>();

const ruleColumns = (isAdmin: boolean) =>
  helper.columns([
    helper.accessor("title", {
      header: "Rule",
      cell: ({ row }) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{row.original.title}</span>
          <span className="font-mono text-xs text-muted-foreground">{row.original.path}</span>
        </div>
      ),
    }),
    helper.accessor("mode", {
      header: "Mode",
      cell: ({ row }) => <RuleModeSelect rule={row.original} isAdmin={isAdmin} />,
    }),
  ]);

const SourceSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    repo: Schema.String.check(
      Schema.isPattern(/^[\w.-]+\/[\w.-]+$/, { message: "Use owner/repo" }),
    ),
    branch: Schema.String,
    root: Schema.String,
  }),
);

function SharedRulesSourceCard({
  settings,
  isAdmin,
}: {
  readonly settings: InstallationSettings;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidate();
  const remap = useMutation({
    mutationFn: () => api.remapSharedRules(installationId),
    onSuccess: () => toast.success("Re-mapping shared rules…"),
    onError: (error) => toast.error(error.message),
  });
  const disable = useMutation({
    mutationFn: () => api.disableSharedRules(installationId),
    onSuccess: async () => {
      await invalidate();
      toast.success("Shared rules disabled");
    },
    onError: (error) => toast.error(error.message),
  });
  const form = useAppForm({
    defaultValues: {
      repo: settings.sharedRules?.repo ?? "",
      branch: settings.sharedRules?.branch ?? "",
      root: settings.sharedRules?.root ?? "",
    },
    validators: { onChange: SourceSchema },
    onSubmit: async ({ value }) => {
      await api.updateSettings(installationId, {
        ...settings,
        sharedRules: {
          repo: value.repo,
          ...(value.branch === "" ? {} : { branch: value.branch }),
          ...(value.root === "" ? {} : { root: value.root }),
        },
      });
      await invalidate();
      toast.success("Shared rules source saved — mapping rules now");
    },
  });

  return (
    <Card>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="flex flex-col gap-6"
      >
        <CardHeader>
          <CardTitle className="text-base">Shared rules repository</CardTitle>
          <CardDescription>
            One repository of Markdown rules for the whole organization. Up to 12 relevant rules are
            applied per review; repository guidelines win on conflict.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup className="grid gap-4 md:grid-cols-3">
            <form.AppField name="repo">
              {(field) => (
                <field.TextField label="Repository" placeholder="acme/engineering-rules" />
              )}
            </form.AppField>
            <form.AppField name="branch">
              {(field) => <field.TextField label="Branch" placeholder="default branch" />}
            </form.AppField>
            <form.AppField name="root">
              {(field) => <field.TextField label="Root directory" placeholder="rules" />}
            </form.AppField>
          </FieldGroup>
        </CardContent>
        <CardFooter className="flex flex-wrap justify-end gap-2 border-t pt-6">
          {settings.sharedRules === undefined ? null : (
            <>
              <AdminButton
                isAdmin={isAdmin}
                type="button"
                variant="ghost"
                disabled={disable.isPending}
                onClick={() => disable.mutate()}
              >
                Disable
              </AdminButton>
              <AdminButton
                isAdmin={isAdmin}
                type="button"
                variant="outline"
                disabled={remap.isPending}
                onClick={() => remap.mutate()}
              >
                <RefreshCw />
                Re-map
              </AdminButton>
            </>
          )}
          {isAdmin ? (
            <form.AppForm>
              <form.SubmitButton label="Save source" />
            </form.AppForm>
          ) : null}
        </CardFooter>
      </form>
    </Card>
  );
}

const CONFIG_EXAMPLE = `{
  "guidelines": {
    "autoDetect": ["**/REVIEW.md"],
    "patterns": [
      { "pattern": "**/migrations/*.sql", "instructions": "No destructive migrations." }
    ]
  }
}`;

function GuidelinesPage() {
  const { installationId } = Route.useParams();
  const { queries, isAdmin } = Route.useRouteContext();
  const { data: settings } = useSuspenseQuery(queries.settings(installationId));
  const { data: rules } = useSuspenseQuery(queries.sharedRules(installationId));
  const columns = useMemo(() => ruleColumns(isAdmin), [isAdmin]);

  return (
    <Page>
      <PageHeader
        title="Guidelines"
        description="Team rules cucabot follows. Rules are always read from the base branch, so a PR can't change its own rules."
      />
      <SharedRulesSourceCard settings={settings} isAdmin={isAdmin} />
      <DataTable
        data={rules}
        columns={columns}
        searchPlaceholder="Search rules"
        empty={
          <EmptyState
            icon={BookText}
            title="No shared rules mapped"
            description="Point cucabot at a repository of Markdown files. The first # heading becomes the rule title."
          />
        }
      />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Repository guidelines</CardTitle>
          <CardDescription>
            Add <code className="rounded bg-muted px-1 py-0.5">REVIEW.md</code> files to any
            directory — they apply to changes inside it, and deeper files win. File-pattern rules
            live in <code className="rounded bg-muted px-1 py-0.5">.cucabot.json</code>:
          </CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="overflow-x-auto rounded-lg bg-muted p-4 font-mono text-[13px] leading-5">
            {CONFIG_EXAMPLE}
          </pre>
        </CardContent>
      </Card>
    </Page>
  );
}
