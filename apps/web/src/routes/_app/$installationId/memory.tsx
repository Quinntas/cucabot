import { formatPercent, formatTimestamp, queryKeys } from "@cucabot/client";
import type { MemoryPatch, MemoryView, RepositoryView } from "@cucabot/contract";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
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
import { Progress } from "@cucabot/ui/components/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@cucabot/ui/components/tabs";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Schema } from "effect";
import {
  Archive,
  ArchiveRestore,
  Ban,
  Brain,
  CircleCheck,
  Copy,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { MemoryStateBadge } from "#components/badges";
import { CopyScopeDialog } from "#components/copy-scope-dialog";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";
import { type MemoryTab, MemorySearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/memory")({
  validateSearch: MemorySearch,
  loaderDeps: ({ search }) => ({ repo: search.repo }),
  loader: ({ context, params, deps }) =>
    context.queryClient.ensureQueryData(context.queries.memories(params.installationId, deps.repo)),
  head: () => ({ meta: [{ title: "Memory · cucabot" }] }),
  component: MemoryPage,
});

/** Pure: which memories belong to a tab. */
const inTab = (tab: MemoryTab) => (memory: MemoryView) =>
  tab === "active"
    ? memory.state !== "archived" && memory.state !== "pending"
    : memory.state === tab;

function useUpdateMemory() {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { readonly id: string; readonly patch: MemoryPatch }) =>
      api.updateMemory(installationId, id, patch),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.memoriesAll(installationId) }),
    onError: (error) => toast.error(error.message),
  });
}

const EditSchema = Schema.toStandardSchemaV1(
  Schema.Struct({ pattern: Schema.NonEmptyString, rationale: Schema.String }),
);

const CreateMemorySchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    category: Schema.Literals(["bug", "security", "error-handling", "performance", "convention"]),
    pattern: Schema.NonEmptyString,
    rationale: Schema.String,
    pathGlob: Schema.String,
  }),
);

function CreateMemoryDialog({
  repoId,
  repoName,
  onClose,
}: {
  readonly repoId: number | null;
  readonly repoName: string | undefined;
  readonly onClose: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();

  const defaultValues: {
    readonly category: "bug" | "security" | "error-handling" | "performance" | "convention";
    readonly pattern: string;
    readonly rationale: string;
    readonly pathGlob: string;
  } = {
    category: "convention",
    pattern: "",
    rationale: "",
    pathGlob: "",
  };

  const form = useAppForm({
    defaultValues,
    validators: { onChange: CreateMemorySchema },
    onSubmit: async ({ value }) => {
      try {
        await api.createMemory(installationId, {
          repoId,
          category: value.category,
          pattern: value.pattern,
          rationale: value.rationale,
          pathGlob: value.pathGlob.trim() === "" ? null : value.pathGlob.trim(),
          pinned: true,
          source: "dashboard",
        });
        await queryClient.invalidateQueries({ queryKey: queryKeys.memoriesAll(installationId) });
        toast.success("Memory created and pinned");
        onClose();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to create memory");
      }
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add memory ({repoName ?? "Org norm"})</DialogTitle>
          <DialogDescription>
            Manually teach cucabot a rule or anti-noise preference. Created memories are pinned and
            protected from decay.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField name="category">
              {(field) => (
                <field.SelectField
                  label="Category"
                  options={[
                    { value: "convention", label: "Convention / Anti-noise" },
                    { value: "bug", label: "Bug prevention" },
                    { value: "security", label: "Security" },
                    { value: "error-handling", label: "Error handling" },
                    { value: "performance", label: "Performance" },
                  ]}
                />
              )}
            </form.AppField>
            <form.AppField name="pattern">
              {(field) => (
                <field.TextareaField
                  label="Pattern / instruction"
                  rows={3}
                  placeholder="Do not flag sync fs calls inside packages/cli scripts."
                />
              )}
            </form.AppField>
            <form.AppField name="rationale">
              {(field) => (
                <field.TextareaField
                  label="Why it matters"
                  rows={2}
                  placeholder="CLI commands run short-lived local processes where sync I/O is intentional."
                />
              )}
            </form.AppField>
            <form.AppField name="pathGlob">
              {(field) => (
                <field.TextField label="Path scope (optional glob)" placeholder="packages/cli/**" />
              )}
            </form.AppField>
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Save memory" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditMemoryDialog({
  memory,
  onClose,
}: {
  readonly memory: MemoryView;
  readonly onClose: () => void;
}) {
  const update = useUpdateMemory();
  const form = useAppForm({
    defaultValues: { pattern: memory.pattern, rationale: memory.rationale },
    validators: { onChange: EditSchema },
    onSubmit: async ({ value }) => {
      await update.mutateAsync({ id: memory.id, patch: value });
      toast.success("Memory updated — it is now protected from decay");
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit memory</DialogTitle>
          <DialogDescription>Edited memories are protected and never decay.</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField name="pattern">
              {(field) => <field.TextareaField label="Pattern" rows={3} />}
            </form.AppField>
            <form.AppField name="rationale">
              {(field) => <field.TextareaField label="Why it matters" rows={3} />}
            </form.AppField>
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Save" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function MemoryActions({
  memory,
  isAdmin,
  onEdit,
  onCopy,
}: {
  readonly memory: MemoryView;
  readonly isAdmin: boolean;
  readonly onEdit: (memory: MemoryView) => void;
  readonly onCopy: (memory: MemoryView) => void;
}) {
  const update = useUpdateMemory();
  const patch = (value: MemoryPatch) => update.mutate({ id: memory.id, patch: value });
  if (memory.state === "pending") {
    return (
      <div className="flex justify-end gap-1 whitespace-nowrap">
        <Button
          size="xs"
          variant="outline"
          disabled={!isAdmin || update.isPending}
          onClick={() => patch({ approved: true })}
        >
          <CircleCheck className="size-3" />
          Approve
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Reject"
          title="Reject"
          disabled={!isAdmin || update.isPending}
          onClick={() => patch({ approved: false })}
        >
          <Ban className="size-3.5" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Edit memory"
          disabled={!isAdmin}
          onClick={() => onEdit(memory)}
        >
          <Pencil className="size-4" />
        </Button>
      </div>
    );
  }
  return (
    <div className="flex justify-end whitespace-nowrap">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label="Memory actions" disabled={!isAdmin}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onEdit(memory)}>
            <Pencil />
            Edit
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onCopy(memory)}>
            <Copy />
            Copy to another repo…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => patch({ pinned: !memory.pinned })}>
            {memory.pinned ? <PinOff /> : <Pin />}
            {memory.pinned ? "Unpin" : "Pin"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => patch({ disabled: !memory.disabled })}>
            {memory.disabled ? <CircleCheck /> : <Ban />}
            {memory.disabled ? "Enable" : "Disable"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => patch({ archived: memory.state !== "archived" })}>
            {memory.state === "archived" ? <ArchiveRestore /> : <Archive />}
            {memory.state === "archived" ? "Restore" : "Archive"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const helper = createColumnHelper<DataTableFeatures, MemoryView>();

const memoryColumns = (
  isAdmin: boolean,
  showRepoColumn: boolean,
  repoMap: ReadonlyMap<number, RepositoryView>,
  onEdit: (memory: MemoryView) => void,
  onCopy: (memory: MemoryView) => void,
) =>
  helper.columns([
    helper.accessor("pattern", {
      header: "Pattern",
      cell: ({ row }) => (
        <div className="flex min-w-64 max-w-lg flex-col gap-1 py-0.5 whitespace-normal">
          <div className="flex items-start gap-1.5 font-medium leading-snug">
            {row.original.pinned ? (
              <Pin className="mt-0.5 size-3.5 shrink-0 text-link" aria-label="Pinned" />
            ) : null}
            <span
              className={
                row.original.disabled
                  ? "break-words text-muted-foreground line-through"
                  : "break-words"
              }
            >
              {row.original.pattern}
            </span>
          </div>
          {row.original.rationale === "" ? null : (
            <p className="line-clamp-3 break-words text-[13px] leading-relaxed text-muted-foreground">
              {row.original.rationale}
            </p>
          )}
          {row.original.pathGlob === null ? null : (
            <span className="font-mono text-xs text-muted-foreground">{row.original.pathGlob}</span>
          )}
        </div>
      ),
    }),
    ...(showRepoColumn
      ? [
          helper.accessor(
            (memory) =>
              memory.repoId === null
                ? ""
                : (repoMap.get(memory.repoId)?.name ?? `Repo #${memory.repoId}`),
            {
              id: "repository",
              header: "Repository",
              cell: ({ row }) => (
                <Badge
                  variant={row.original.repoId === null ? "outline" : "secondary"}
                  className="font-mono text-xs whitespace-nowrap"
                >
                  {row.original.repoId === null
                    ? "Org norm"
                    : (repoMap.get(row.original.repoId)?.name ?? `Repo #${row.original.repoId}`)}
                </Badge>
              ),
            },
          ),
        ]
      : []),
    helper.accessor("category", {
      header: "Category",
      cell: ({ getValue }) => (
        <Badge variant="outline" className="whitespace-nowrap">
          {getValue()}
        </Badge>
      ),
    }),
    helper.accessor("confidence", {
      header: "Confidence",
      cell: ({ getValue }) => (
        <div className="flex w-24 items-center gap-2 whitespace-nowrap">
          <Progress value={getValue() * 100} className="h-1.5" />
          <span className="font-mono text-xs tabular-nums">{formatPercent(getValue())}</span>
        </div>
      ),
    }),
    helper.accessor("observations", {
      header: "Seen",
      cell: ({ getValue }) => <span className="whitespace-nowrap tabular-nums">{getValue()}×</span>,
    }),
    helper.accessor((memory) => memory.appliedCount ?? 0, {
      id: "usage",
      header: "Usage",
      cell: ({ row }) => {
        const confirmed = row.original.reinforcedCount ?? 0;
        const dismissed = row.original.weakenedCount ?? 0;
        return (
          <div
            className="flex flex-col whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground"
            title="Reviews that used the rule · fixes that confirmed it · dismissals that went against it"
          >
            <span>{row.original.appliedCount ?? 0} used</span>
            <span>
              {confirmed} ✓ · {dismissed} ✗
              {confirmed + dismissed === 0
                ? ""
                : ` · ${formatPercent(confirmed / (confirmed + dismissed))}`}
            </span>
          </div>
        );
      },
    }),
    helper.accessor("lastSeenAt", {
      header: "Last seen",
      sortFn: "datetime",
      cell: ({ getValue }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {formatTimestamp(getValue())}
        </span>
      ),
    }),
    helper.accessor("state", {
      header: "State",
      cell: ({ getValue }) => (
        <div className="whitespace-nowrap">
          <MemoryStateBadge state={getValue()} />
        </div>
      ),
    }),
    helper.display({
      id: "actions",
      header: () => <div className="text-right">Actions</div>,
      cell: ({ row }) => (
        <MemoryActions memory={row.original} isAdmin={isAdmin} onEdit={onEdit} onCopy={onCopy} />
      ),
    }),
  ]);

const isMemoryTab = (value: string): value is MemoryTab =>
  value === "active" || value === "pending" || value === "archived";

function MemoryPage() {
  const { installationId } = Route.useParams();
  const { tab, repo } = Route.useSearch();
  const { queries, api, isAdmin } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data } = useSuspenseQuery(queries.memories(installationId, repo));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const repoMap = useMemo(
    () => new Map<number, RepositoryView>(repositories.map((item) => [item.id, item])),
    [repositories],
  );
  const activeRepo = repo === undefined ? undefined : repoMap.get(repo);
  const repoName = activeRepo === undefined ? undefined : `${activeRepo.owner}/${activeRepo.name}`;

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<MemoryView | null>(null);
  const [copyingOne, setCopyingOne] = useState<MemoryView | null>(null);
  const [copyingAll, setCopyingAll] = useState(false);

  const copyOne = useMutation({
    mutationFn: ({
      id,
      targetRepoId,
    }: {
      readonly id: string;
      readonly targetRepoId: number | null;
    }) => api.copyMemory(installationId, id, targetRepoId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.memoriesAll(installationId) });
      toast.success("Memory copied");
    },
    onError: (error) => toast.error(error.message),
  });

  const copyAll = useMutation({
    mutationFn: (targetRepoId: number | null) =>
      api.copyAllMemories(installationId, activeRepo?.id ?? null, targetRepoId),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.memoriesAll(installationId) });
      toast.success(`Copied ${result.copied} memor${result.copied === 1 ? "y" : "ies"}`);
    },
    onError: (error) => toast.error(error.message),
  });

  const columns = useMemo(
    () => memoryColumns(isAdmin, activeRepo === undefined, repoMap, setEditing, setCopyingOne),
    [isAdmin, activeRepo, repoMap],
  );
  const rows = useMemo(() => data.filter(inTab(tab)), [data, tab]);
  const copyableCount =
    activeRepo === undefined
      ? 0
      : data.filter((item) => item.state !== "archived" && item.repoId === activeRepo.id).length;

  return (
    <Page>
      <PageHeader
        title="Memory"
        description={
          repoName === undefined
            ? "Memories are scoped per repository. Select a repository in the sidebar to focus on it, or copy any memory between repositories."
            : `Learned review memories for ${repoName}. Copy any memory or the entire set to another repository.`
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {copyableCount > 0 ? (
              <AdminButton isAdmin={isAdmin} variant="outline" onClick={() => setCopyingAll(true)}>
                <Copy />
                Copy all to repo…
              </AdminButton>
            ) : null}
            <AdminButton isAdmin={isAdmin} onClick={() => setCreating(true)}>
              <Plus />
              Add memory
            </AdminButton>
          </div>
        }
      />
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (isMemoryTab(value)) {
            void navigate({
              search: repo === undefined ? { tab: value } : { tab: value, repo },
            });
          }
        }}
      >
        <TabsList>
          <TabsTrigger value="active">Active · {data.filter(inTab("active")).length}</TabsTrigger>
          <TabsTrigger value="pending">
            Pending approval · {data.filter(inTab("pending")).length}
          </TabsTrigger>
          <TabsTrigger value="archived">
            Archived · {data.filter(inTab("archived")).length}
          </TabsTrigger>
        </TabsList>
        <TabsContent key={tab} value={tab} className="mt-4">
          <DataTable
            key={`${tab}-${repo ?? "all"}`}
            data={rows}
            columns={columns}
            searchPlaceholder="Search memories"
            empty={
              <EmptyState
                icon={Brain}
                title="Nothing learned here yet"
                description="When a developer replies and resolves a review thread or fixes a finding before merging, cucabot stores the rule for that repository."
              />
            }
          />
        </TabsContent>
      </Tabs>
      {creating ? (
        <CreateMemoryDialog
          repoId={activeRepo?.id ?? null}
          repoName={repoName}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {editing === null ? null : (
        <EditMemoryDialog memory={editing} onClose={() => setEditing(null)} />
      )}
      {copyingOne === null ? null : (
        <CopyScopeDialog
          title="Copy memory to scope"
          description="Choose a repository (or All repositories for an org norm) to receive a copy of this memory."
          repositories={repositories}
          excludeRepoId={copyingOne.repoId}
          allowOrgTarget
          pending={copyOne.isPending}
          onConfirm={async (targetRepoId) => {
            await copyOne.mutateAsync({ id: copyingOne.id, targetRepoId });
          }}
          onClose={() => setCopyingOne(null)}
        />
      )}
      {copyingAll && activeRepo !== undefined ? (
        <CopyScopeDialog
          title={`Copy all ${copyableCount} active memor${copyableCount === 1 ? "y" : "ies"}`}
          description={`Copy active memories from ${repoName} into another repository.`}
          repositories={repositories}
          excludeRepoId={activeRepo.id}
          allowOrgTarget={false}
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
