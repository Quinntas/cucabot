import { formatTimestamp, queryKeys } from "@cucabot/client";
import type {
  GuidelineView,
  InstallationSettings,
  RepositoryView,
  SharedRuleMode,
  SharedRuleView,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@cucabot/ui/components/dropdown-menu";
import { FieldGroup } from "@cucabot/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { Switch } from "@cucabot/ui/components/switch";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";
import { BookText, Copy, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { CopyScopeDialog } from "#components/copy-scope-dialog";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";
import { ScopeSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/guidelines")({
  validateSearch: ScopeSearch,
  loaderDeps: ({ search }) => ({ repo: search.repo }),
  loader: ({ context, params, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(context.queries.settings(params.installationId)),
      context.queryClient.ensureQueryData(
        context.queries.guidelines(params.installationId, deps.repo),
      ),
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
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.guidelinesAll(installationId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.sharedRules(installationId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) }),
    ]);
}

const GuidelineSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    title: Schema.NonEmptyString,
    pathGlob: Schema.String,
    content: Schema.NonEmptyString,
  }),
);

function GuidelineDialog({
  editing,
  repoId,
  repoName,
  onClose,
}: {
  readonly editing: GuidelineView | null;
  readonly repoId: number | undefined;
  readonly repoName: string | undefined;
  readonly onClose: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidate();

  const form = useAppForm({
    defaultValues: {
      title: editing?.title ?? "",
      pathGlob: editing?.pathGlob ?? "",
      content: editing?.content ?? "",
    },
    validators: { onChange: GuidelineSchema },
    onSubmit: async ({ value }) => {
      if (editing === null) {
        await api.createGuideline(installationId, {
          repoId: repoId ?? null,
          title: value.title,
          pathGlob: value.pathGlob.trim() === "" ? null : value.pathGlob.trim(),
          content: value.content,
          enabled: true,
        });
        toast.success("Guideline created");
      } else {
        await api.updateGuideline(installationId, editing.id, {
          title: value.title,
          pathGlob: value.pathGlob.trim() === "" ? null : value.pathGlob.trim(),
          content: value.content,
        });
        toast.success("Guideline updated");
      }
      await invalidate();
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing === null ? "Add guideline" : "Edit guideline"}{" "}
            {editing === null
              ? repoName === undefined
                ? "(All repositories)"
                : `(${repoName})`
              : ""}
          </DialogTitle>
          <DialogDescription>
            Guidelines are injected into every matching pull request review.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField name="title">
              {(field) => (
                <field.TextField label="Title" placeholder="No destructive SQL migrations" />
              )}
            </form.AppField>
            <form.AppField name="pathGlob">
              {(field) => (
                <field.TextField
                  label="File pattern (optional)"
                  placeholder="**/migrations/*.sql"
                  description="Leave empty to apply to all changed files."
                />
              )}
            </form.AppField>
            <form.AppField name="content">
              {(field) => (
                <field.TextareaField
                  label="Instructions"
                  rows={5}
                  placeholder="Flag DROP COLUMN, DROP TABLE, or NOT NULL additions without defaults."
                />
              )}
            </form.AppField>
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label={editing === null ? "Add guideline" : "Save changes"} />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const guidelineHelper = createColumnHelper<DataTableFeatures, GuidelineView>();

function GuidelineToggle({
  guideline,
  isAdmin,
}: {
  readonly guideline: GuidelineView;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidate();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      api.updateGuideline(installationId, guideline.id, { enabled }),
    onSuccess: invalidate,
    onError: (error) => toast.error(error.message),
  });
  return (
    <Switch
      checked={guideline.enabled}
      disabled={!isAdmin || toggle.isPending}
      aria-label={`Toggle ${guideline.title}`}
      onCheckedChange={(checked) => toggle.mutate(checked)}
    />
  );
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

const ruleHelper = createColumnHelper<DataTableFeatures, SharedRuleView>();

const ruleColumns = (isAdmin: boolean) =>
  ruleHelper.columns([
    ruleHelper.accessor("title", {
      header: "Rule",
      cell: ({ row }) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{row.original.title}</span>
          <span className="font-mono text-xs text-muted-foreground">{row.original.path}</span>
        </div>
      ),
    }),
    ruleHelper.accessor("mode", {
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
          <CardTitle className="text-base">Shared rules repository (org-wide)</CardTitle>
          <CardDescription>
            Sync a Git repository of Markdown rules across the whole organization. Up to 12 relevant
            rules apply per review; repository guidelines win on conflict.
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

const buildGuidelineColumns = (
  isAdmin: boolean,
  repoMap: ReadonlyMap<number, RepositoryView>,
  onEdit: (guideline: GuidelineView) => void,
  onCopy: (guideline: GuidelineView) => void,
  onDelete: (id: string) => void,
) =>
  guidelineHelper.columns([
    guidelineHelper.accessor("enabled", {
      header: "On",
      cell: ({ row }) => <GuidelineToggle guideline={row.original} isAdmin={isAdmin} />,
    }),
    guidelineHelper.accessor("title", {
      header: "Guideline",
      cell: ({ row }) => (
        <div className="flex max-w-xl flex-col gap-1 py-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{row.original.title}</span>
            {row.original.repoId === null ? (
              <Badge variant="outline" className="text-[11px] text-muted-foreground">
                All repositories
              </Badge>
            ) : (
              <Badge variant="secondary" className="font-mono text-[11px]">
                {repoMap.get(row.original.repoId)?.name ?? `Repo #${row.original.repoId}`}
              </Badge>
            )}
          </div>
          <span className="line-clamp-2 text-[13px] whitespace-normal text-muted-foreground">
            {row.original.content}
          </span>
          {row.original.pathGlob === null ? null : (
            <span className="font-mono text-xs text-muted-foreground">{row.original.pathGlob}</span>
          )}
        </div>
      ),
    }),
    guidelineHelper.accessor("updatedAt", {
      header: "Updated",
      sortFn: "datetime",
      cell: ({ getValue }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {formatTimestamp(getValue())}
        </span>
      ),
    }),
    guidelineHelper.display({
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex justify-end">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Guideline actions"
                disabled={!isAdmin}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onEdit(row.original)}>
                <Pencil />
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onCopy(row.original)}>
                <Copy />
                Copy to another repo…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => onDelete(row.original.id)}>
                <Trash2 />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ),
    }),
  ]);

function GuidelinesPage() {
  const { installationId } = Route.useParams();
  const { repo } = Route.useSearch();
  const { queries, api, isAdmin } = Route.useRouteContext();
  const invalidate = useInvalidate();
  const { data: orgScoped } = useSuspenseQuery(queries.settings(installationId));
  const { data: customGuidelines } = useSuspenseQuery(queries.guidelines(installationId, repo));
  const { data: rules } = useSuspenseQuery(queries.sharedRules(installationId));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const repoMap = useMemo(
    () => new Map<number, RepositoryView>(repositories.map((item) => [item.id, item])),
    [repositories],
  );
  const activeRepo = repo === undefined ? undefined : repoMap.get(repo);
  const repoName = activeRepo === undefined ? undefined : `${activeRepo.owner}/${activeRepo.name}`;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<GuidelineView | null>(null);
  const [copyingOne, setCopyingOne] = useState<GuidelineView | null>(null);
  const [copyingAll, setCopyingAll] = useState(false);

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteGuideline(installationId, id),
    onSuccess: async () => {
      await invalidate();
      toast.success("Guideline deleted");
    },
    onError: (error) => toast.error(error.message),
  });

  const copyOne = useMutation({
    mutationFn: ({
      id,
      targetRepoId,
    }: {
      readonly id: string;
      readonly targetRepoId: number | null;
    }) => api.copyGuideline(installationId, id, targetRepoId),
    onSuccess: async () => {
      await invalidate();
      toast.success("Guideline copied");
    },
    onError: (error) => toast.error(error.message),
  });

  const copyAll = useMutation({
    mutationFn: (targetRepoId: number | null) =>
      api.copyAllGuidelines(installationId, activeRepo?.id ?? null, targetRepoId),
    onSuccess: async (result) => {
      await invalidate();
      toast.success(`Copied ${result.copied} guideline${result.copied === 1 ? "" : "s"}`);
    },
    onError: (error) => toast.error(error.message),
  });

  const guidelineColumns = useMemo(
    () =>
      buildGuidelineColumns(
        isAdmin,
        repoMap,
        (item) => {
          setEditing(item);
          setDialogOpen(true);
        },
        setCopyingOne,
        (id) => remove.mutate(id),
      ),
    [isAdmin, remove, repoMap],
  );

  const sharedColumns = useMemo(() => ruleColumns(isAdmin), [isAdmin]);
  const ownGuidelinesCount = customGuidelines.filter(
    (item) => item.repoId === (activeRepo?.id ?? null),
  ).length;

  return (
    <Page>
      <PageHeader
        title="Guidelines"
        description={
          repoName === undefined
            ? "Custom guidelines applied across all repositories, plus optional shared rules repo and in-repo REVIEW.md files."
            : `Guidelines active for ${repoName} (includes org-wide rules). Copy rules to any other repository in one click.`
        }
        actions={
          <div className="flex items-center gap-2">
            {ownGuidelinesCount > 0 ? (
              <AdminButton isAdmin={isAdmin} variant="outline" onClick={() => setCopyingAll(true)}>
                <Copy />
                Copy all to repo…
              </AdminButton>
            ) : null}
            <AdminButton
              isAdmin={isAdmin}
              onClick={() => {
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus />
              Add guideline
            </AdminButton>
          </div>
        }
      />

      <DataTable
        data={customGuidelines}
        columns={guidelineColumns}
        searchPlaceholder="Search guidelines"
        empty={
          <EmptyState
            icon={BookText}
            title="No custom guidelines yet"
            description="Create review guidelines for this scope, or copy guidelines from another repository."
          />
        }
      />

      {repo === undefined ? (
        <>
          <SharedRulesSourceCard settings={orgScoped.settings} isAdmin={isAdmin} />
          {rules.length === 0 ? null : (
            <DataTable
              data={rules}
              columns={sharedColumns}
              searchPlaceholder="Search shared rules"
              empty={
                <EmptyState
                  icon={BookText}
                  title="No shared rules mapped"
                  description="Sync a shared rules repository above."
                />
              }
            />
          )}
        </>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">In-repo guidelines (REVIEW.md)</CardTitle>
          <CardDescription>
            You can also commit <code className="rounded bg-muted px-1 py-0.5">REVIEW.md</code>{" "}
            files in any directory — deeper files win, and rules are always read from the base
            branch. File-pattern rules can also live in{" "}
            <code className="rounded bg-muted px-1 py-0.5">.cucabot.json</code>:
          </CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="whitespace-pre-wrap break-words rounded-lg bg-muted p-4 font-mono text-[13px] leading-5">
            {CONFIG_EXAMPLE}
          </pre>
        </CardContent>
      </Card>

      {dialogOpen ? (
        <GuidelineDialog
          editing={editing}
          repoId={activeRepo?.id}
          repoName={repoName}
          onClose={() => {
            setDialogOpen(false);
            setEditing(null);
          }}
        />
      ) : null}

      {copyingOne === null ? null : (
        <CopyScopeDialog
          title={`Copy “${copyingOne.title}”`}
          description="Choose which repository (or All repositories) should receive a copy of this guideline."
          repositories={repositories}
          excludeRepoId={copyingOne.repoId}
          pending={copyOne.isPending}
          onConfirm={async (targetRepoId) => {
            await copyOne.mutateAsync({ id: copyingOne.id, targetRepoId });
          }}
          onClose={() => setCopyingOne(null)}
        />
      )}

      {copyingAll ? (
        <CopyScopeDialog
          title={`Copy all ${ownGuidelinesCount} guideline${ownGuidelinesCount === 1 ? "" : "s"}`}
          description={`Copy all guidelines from ${repoName ?? "All repositories"} into another scope.`}
          repositories={repositories}
          excludeRepoId={activeRepo?.id ?? null}
          pending={copyAll.isPending}
          onConfirm={async (targetRepoId) => {
            await copyAll.mutateAsync(targetRepoId);
          }}
          onClose={() => setCopyingAll(false)}
        />
      ) : null}
    </Page>
  );
}
