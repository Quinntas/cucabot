import { formatPercent, formatTimestamp, queryKeys } from "@cucabot/client";
import type { MemoryPatch, MemoryView } from "@cucabot/contract";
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
import { Tabs, TabsList, TabsTrigger } from "@cucabot/ui/components/tabs";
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
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { MemoryStateBadge } from "#components/badges";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";
import { type MemoryTab, MemorySearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/memory")({
  validateSearch: MemorySearch,
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.memories(params.installationId)),
  head: () => ({ meta: [{ title: "Memory · cucabot" }] }),
  component: MemoryPage,
});

/** Pure: which memories belong to a tab. */
const inTab = (tab: MemoryTab) => (memory: MemoryView) => {
  if (tab === "archived") {
    return memory.state === "archived";
  }
  return (
    memory.state !== "archived" &&
    (tab === "norms" ? memory.repoId === null : memory.repoId !== null)
  );
};

function useUpdateMemory() {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { readonly id: string; readonly patch: MemoryPatch }) =>
      api.updateMemory(installationId, id, patch),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.memories(installationId) }),
    onError: (error) => toast.error(error.message),
  });
}

const EditSchema = Schema.toStandardSchemaV1(
  Schema.Struct({ pattern: Schema.NonEmptyString, rationale: Schema.String }),
);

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
}: {
  readonly memory: MemoryView;
  readonly isAdmin: boolean;
  readonly onEdit: (memory: MemoryView) => void;
}) {
  const update = useUpdateMemory();
  const patch = (value: MemoryPatch) => update.mutate({ id: memory.id, patch: value });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon-sm" variant="ghost" aria-label="Memory actions" disabled={!isAdmin}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => onEdit(memory)}>
          <Pencil />
          Edit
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
  );
}

const helper = createColumnHelper<DataTableFeatures, MemoryView>();

const memoryColumns = (isAdmin: boolean, onEdit: (memory: MemoryView) => void) =>
  helper.columns([
    helper.accessor("pattern", {
      header: "Pattern",
      cell: ({ row }) => (
        <div className="flex max-w-xl flex-col gap-1 py-1">
          <span className="flex items-center gap-1.5 font-medium">
            {row.original.pinned ? (
              <Pin className="size-3.5 text-link" aria-label="Pinned" />
            ) : null}
            <span className={row.original.disabled ? "text-muted-foreground line-through" : ""}>
              {row.original.pattern}
            </span>
          </span>
          <span className="text-[13px] whitespace-normal text-muted-foreground">
            {row.original.rationale}
          </span>
          {row.original.pathGlob === null ? null : (
            <span className="font-mono text-xs text-muted-foreground">{row.original.pathGlob}</span>
          )}
        </div>
      ),
    }),
    helper.accessor("category", {
      header: "Category",
      cell: ({ getValue }) => <Badge variant="outline">{getValue()}</Badge>,
    }),
    helper.accessor("confidence", {
      header: "Confidence",
      cell: ({ getValue }) => (
        <div className="flex w-28 items-center gap-2">
          <Progress value={getValue() * 100} className="h-1.5" />
          <span className="font-mono text-xs tabular-nums">{formatPercent(getValue())}</span>
        </div>
      ),
    }),
    helper.accessor("observations", {
      header: "Seen",
      cell: ({ getValue }) => <span className="tabular-nums">{getValue()}×</span>,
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
      cell: ({ getValue }) => <MemoryStateBadge state={getValue()} />,
    }),
    helper.display({
      id: "actions",
      header: "",
      cell: ({ row }) => <MemoryActions memory={row.original} isAdmin={isAdmin} onEdit={onEdit} />,
    }),
  ]);

const TAB_DESCRIPTIONS: Readonly<Record<MemoryTab, string>> = {
  active: "Patterns learned from feedback your team acted on in each repository.",
  norms: "Patterns confirmed in several repositories, applied across the organization.",
  archived: "Memories that decayed or were archived. Restore one to use it again.",
};

const isMemoryTab = (value: string): value is MemoryTab =>
  value === "active" || value === "norms" || value === "archived";

function MemoryPage() {
  const { installationId } = Route.useParams();
  const { tab } = Route.useSearch();
  const { queries, isAdmin } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const { data } = useSuspenseQuery(queries.memories(installationId));
  const [editing, setEditing] = useState<MemoryView | null>(null);
  const columns = useMemo(() => memoryColumns(isAdmin, setEditing), [isAdmin]);
  const rows = useMemo(() => data.filter(inTab(tab)), [data, tab]);

  return (
    <Page>
      <PageHeader title="Memory" description={TAB_DESCRIPTIONS[tab]} />
      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (isMemoryTab(value)) {
            void navigate({ search: { tab: value } });
          }
        }}
      >
        <TabsList>
          <TabsTrigger value="active">Active · {data.filter(inTab("active")).length}</TabsTrigger>
          <TabsTrigger value="norms">Norms · {data.filter(inTab("norms")).length}</TabsTrigger>
          <TabsTrigger value="archived">
            Archived · {data.filter(inTab("archived")).length}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <DataTable
        key={tab}
        data={rows}
        columns={columns}
        searchPlaceholder="Search memories"
        empty={
          <EmptyState
            icon={Brain}
            title="Nothing learned here yet"
            description="When an author fixes a bug, security or error-handling finding before merging, cucabot remembers the lesson."
          />
        }
      />
      {editing === null ? null : (
        <EditMemoryDialog memory={editing} onClose={() => setEditing(null)} />
      )}
    </Page>
  );
}
