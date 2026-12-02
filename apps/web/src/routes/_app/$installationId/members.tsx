import { formatTimestamp, queryKeys } from "@cucabot/client";
import { type InviteView, MemberRole, type MemberView } from "@cucabot/contract";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@cucabot/ui/components/alert-dialog";
import { Avatar, AvatarFallback } from "@cucabot/ui/components/avatar";
import { Badge } from "@cucabot/ui/components/badge";
import { Button } from "@cucabot/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@cucabot/ui/components/select";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { Schema } from "effect";
import { Mail, RefreshCw, Trash2, UserPlus, Users } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/members")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.members(params.installationId)),
  head: () => ({ meta: [{ title: "Members · cucabot" }] }),
  component: MembersPage,
});

const ROLES: ReadonlyArray<{ readonly value: MemberRole; readonly label: string }> = [
  { value: "admin", label: "Admin" },
  { value: "member", label: "Member (read-only)" },
];

const initials = (value: string) =>
  value
    .split(/[\s@._-]+/)
    .filter((part) => part.length > 0)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

const InviteForm = Schema.Struct({
  email: Schema.String.check(
    Schema.isPattern(/^\S+@\S+\.\S+$/, { message: "Enter a valid email address" }),
  ),
  role: MemberRole,
});
const InviteSchema = Schema.toStandardSchemaV1(InviteForm);

const inviteDefaults: typeof InviteForm.Encoded = { email: "", role: "member" };

function AddMemberDialog({ onClose }: { readonly onClose: () => void }) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const form = useAppForm({
    defaultValues: inviteDefaults,
    validators: { onChange: InviteSchema },
    onSubmit: async ({ value }) => {
      const result = await api.addMember(installationId, value);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.members(installationId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.billing(installationId) }),
      ]);
      toast.success(
        result["invited"] === true
          ? `Invitation saved for ${value.email} — access applies on sign-in`
          : `Added ${value.email} to the organization`,
      );
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add or invite member</DialogTitle>
          <DialogDescription>
            Existing cucabot users get immediate access; new emails are granted access automatically
            when they sign in.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField name="email">
              {(field) => (
                <field.TextField label="Email" type="email" placeholder="teammate@acme.com" />
              )}
            </form.AppField>
            <form.AppField name="role">
              {(field) => (
                <field.SelectField
                  label="Role"
                  options={ROLES}
                  description="Admins can change settings, models, guidelines, and members."
                />
              )}
            </form.AppField>
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Add member" pendingLabel="Adding…" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const helper = createColumnHelper<DataTableFeatures, MemberView>();

function RoleSelect({
  member,
  isAdmin,
  isSelf,
}: {
  readonly member: MemberView;
  readonly isAdmin: boolean;
  readonly isSelf: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (role: MemberRole) => api.updateMemberRole(installationId, member.userId, { role }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.members(installationId) });
      toast.success(`Updated role for ${member.name}`);
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Select
      value={member.role}
      disabled={!isAdmin || isSelf || update.isPending}
      onValueChange={(value) => {
        if (value === "admin" || value === "member") {
          update.mutate(value);
        }
      }}
    >
      <SelectTrigger size="sm" className="w-40" aria-label={`Role for ${member.name}`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {ROLES.map((role) => (
          <SelectItem key={role.value} value={role.value}>
            {role.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function PendingInvitesCard({
  invites,
  isAdmin,
}: {
  readonly invites: ReadonlyArray<InviteView>;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const cancel = useMutation({
    mutationFn: (inviteId: string) => api.deleteInvite(installationId, inviteId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.members(installationId) });
      toast.success("Invitation cancelled");
    },
    onError: (error) => toast.error(error.message),
  });

  if (invites.length === 0) {
    return null;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Pending invitations ({invites.length})</CardTitle>
        <CardDescription>
          These people will join automatically as soon as they sign in with the matching email.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {invites.map((invite) => (
          <div
            key={invite.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5"
          >
            <div className="flex items-center gap-3">
              <Mail className="size-4 text-muted-foreground" />
              <div>
                <div className="text-sm font-medium">{invite.email}</div>
                <div className="text-xs text-muted-foreground">
                  Invited {formatTimestamp(invite.createdAt)}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="outline">{invite.role}</Badge>
              <AdminButton
                isAdmin={isAdmin}
                size="sm"
                variant="ghost"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate(invite.id)}
              >
                <Trash2 className="size-3.5" />
                Revoke
              </AdminButton>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

const memberColumns = (
  isAdmin: boolean,
  currentUserId: string,
  onRemove: (member: MemberView) => void,
) =>
  helper.columns([
    helper.accessor("name", {
      header: "Member",
      cell: ({ row }) => (
        <div className="flex items-center gap-3">
          <Avatar className="size-8 rounded-lg">
            <AvatarFallback className="rounded-lg text-xs">
              {initials(row.original.name || row.original.email)}
            </AvatarFallback>
          </Avatar>
          <div className="flex flex-col">
            <span className="flex items-center gap-1.5 font-medium">
              {row.original.name}
              {row.original.userId === currentUserId ? (
                <Badge variant="secondary" className="text-[10px]">
                  You
                </Badge>
              ) : null}
            </span>
            <span className="text-xs text-muted-foreground">{row.original.email}</span>
          </div>
        </div>
      ),
    }),
    helper.accessor("role", {
      header: "Role",
      cell: ({ row }) => (
        <RoleSelect
          member={row.original}
          isAdmin={isAdmin}
          isSelf={row.original.userId === currentUserId}
        />
      ),
    }),
    helper.accessor("createdAt", {
      header: "Joined",
      sortFn: "datetime",
      cell: ({ getValue }) => (
        <span className="text-muted-foreground">{formatTimestamp(getValue())}</span>
      ),
    }),
    helper.display({
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex justify-end">
          <AdminButton
            isAdmin={isAdmin}
            size="sm"
            variant="ghost"
            disabled={row.original.userId === currentUserId}
            onClick={() => onRemove(row.original)}
          >
            <Trash2 className="size-3.5" />
            Remove
          </AdminButton>
        </div>
      ),
    }),
  ]);

function MembersPage() {
  const { installationId } = Route.useParams();
  const { queries, api, me, isAdmin } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { data } = useSuspenseQuery(queries.members(installationId));
  const { data: billing } = useSuspenseQuery(queries.billing(installationId));
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<MemberView | null>(null);

  const sync = useMutation({
    mutationFn: api.syncInstallations,
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.installations }),
        queryClient.invalidateQueries({ queryKey: queryKeys.members(installationId) }),
      ]);
      await router.invalidate();
      toast.success("Synced memberships from GitHub");
    },
    onError: (error) => toast.error(error.message),
  });

  const remove = useMutation({
    mutationFn: (userId: string) => api.removeMember(installationId, userId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.members(installationId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.billing(installationId) }),
      ]);
      toast.success("Member removed");
      setRemoving(null);
    },
    onError: (error) => toast.error(error.message),
  });

  const columns = useMemo(
    () => memberColumns(isAdmin, me.userId, setRemoving),
    [isAdmin, me.userId],
  );

  return (
    <Page>
      <PageHeader
        title="Members"
        description="Manage who can view insights and configure cucabot in this organization."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {billing.billingMode === "enforced" && billing.limits.maxMembers !== null ? (
              <Badge variant="outline" className="font-mono text-xs">
                {data.members.length + data.invites.length} / {billing.limits.maxMembers} seats
              </Badge>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={sync.isPending}
              onClick={() => sync.mutate()}
            >
              <RefreshCw />
              Sync from GitHub
            </Button>
            <AdminButton isAdmin={isAdmin} onClick={() => setAdding(true)}>
              <UserPlus />
              Add member
            </AdminButton>
          </div>
        }
      />
      <DataTable
        data={data.members}
        columns={columns}
        searchPlaceholder="Search members"
        empty={
          <EmptyState
            icon={Users}
            title="No members yet"
            description="Invite teammates by email or sync memberships from GitHub."
          />
        }
      />
      <PendingInvitesCard invites={data.invites} isAdmin={isAdmin} />
      {adding ? <AddMemberDialog onClose={() => setAdding(false)} /> : null}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              They will lose access to this organization in cucabot until re-invited or re-synced.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={() => (removing === null ? undefined : remove.mutate(removing.userId))}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
