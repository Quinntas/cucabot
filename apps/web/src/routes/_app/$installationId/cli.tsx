import { formatTimestamp, queryKeys } from "@cucabot/client";
import { BRAND, CLI_ENV_API_KEY, CLI_ENV_API_URL, type CliTokenView } from "@cucabot/contract";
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
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Schema } from "effect";
import { BookOpen, KeyRound, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { FeatureLockBadge } from "#components/billing-banner";
import { CopySnippet } from "#components/copy-snippet";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/cli")({
  loader: ({ context }) => context.queryClient.ensureQueryData(context.queries.cliTokens()),
  head: () => ({ meta: [{ title: `CLI & Skill · ${BRAND.displayName}` }] }),
  component: CliPage,
});

const TokenForm = Schema.Struct({
  label: Schema.NonEmptyString,
  ttlDays: Schema.Int,
});
const TokenSchema = Schema.toStandardSchemaV1(TokenForm);

function CreateTokenDialog({
  installationId,
  serverOrigin,
  onClose,
}: {
  readonly installationId: number;
  readonly serverOrigin: string;
  readonly onClose: () => void;
}) {
  const { api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const form = useAppForm({
    defaultValues: { label: "CI / Headless", ttlDays: 90 },
    validators: { onChange: TokenSchema },
    onSubmit: async ({ value }) => {
      const created = await api.createCliToken({
        ...value,
        kind: "ci",
        installationId,
      });
      setCreatedToken(created.token);
      await queryClient.invalidateQueries({ queryKey: queryKeys.cliTokens });
      toast.success("Token created");
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Create CLI / CI token</DialogTitle>
          <DialogDescription>
            Shown once. Use it in CI runners or headless shells without opening a browser.
          </DialogDescription>
        </DialogHeader>
        {createdToken === null ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void form.handleSubmit();
            }}
          >
            <FieldGroup>
              <form.AppField name="label">
                {(field) => <field.TextField label="Label" placeholder="GitHub Actions CI" />}
              </form.AppField>
              <form.AppField name="ttlDays">
                {(field) => (
                  <field.NumberField
                    label="Expiration (days)"
                    min={1}
                    max={365}
                    description="Between 1 and 365 days."
                  />
                )}
              </form.AppField>
            </FieldGroup>
            <DialogFooter className="mt-6">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <form.AppForm>
                <form.SubmitButton label="Create token" pendingLabel="Creating…" />
              </form.AppForm>
            </DialogFooter>
          </form>
        ) : (
          <div className="flex flex-col gap-3">
            <CopySnippet
              label="Environment variables"
              command={`export ${CLI_ENV_API_URL}="${serverOrigin}" ${CLI_ENV_API_KEY}="${createdToken}"`}
            />
            <DialogFooter className="mt-2">
              <Button type="button" onClick={onClose}>
                Done
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const helper = createColumnHelper<DataTableFeatures, CliTokenView>();

const tokenColumns = (onRevoke: (id: string) => void) =>
  helper.columns([
    helper.accessor("label", {
      header: "Token",
      cell: ({ row }) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-medium">{row.original.label}</span>
          <span className="font-mono text-xs text-muted-foreground">{row.original.prefix}…</span>
        </div>
      ),
    }),
    helper.accessor((token) => token.lastUsedAt ?? "", {
      id: "lastUsed",
      header: "Last used",
      cell: ({ row }) => (
        <span className="text-muted-foreground">
          {row.original.lastUsedAt === null ? "Never" : formatTimestamp(row.original.lastUsedAt)}
        </span>
      ),
    }),
    helper.accessor("expiresAt", {
      header: "Expires",
      sortFn: "datetime",
      cell: ({ getValue }) => (
        <Badge variant="outline" className="font-mono text-xs">
          {new Date(getValue()).toLocaleDateString()}
        </Badge>
      ),
    }),
    helper.display({
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex justify-end">
          <Button size="sm" variant="ghost" onClick={() => onRevoke(row.original.id)}>
            <Trash2 className="size-3.5" />
            Revoke
          </Button>
        </div>
      ),
    }),
  ]);

function CliPage() {
  const { installationId } = Route.useParams();
  const { queries, api } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const { data: tokens } = useSuspenseQuery(queries.cliTokens());
  const { data: billing } = useSuspenseQuery(queries.billing(installationId));
  const [creating, setCreating] = useState(false);
  const origin = typeof window === "undefined" ? "http://localhost:3091" : window.location.origin;

  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeCliToken(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.cliTokens });
      toast.success("Token revoked");
    },
    onError: (error) => toast.error(error.message),
  });

  const columns = useMemo(() => tokenColumns((id) => revoke.mutate(id)), [revoke]);

  return (
    <Page>
      <PageHeader
        title="CLI tokens"
        description="Manage personal CLI sessions and tokens for CI or headless shells."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" asChild>
              <Link to="/$installationId/docs" params={{ installationId }} hash="cli">
                <BookOpen />
                CLI setup
              </Link>
            </Button>
            {billing.features.ciTokens ? null : (
              <FeatureLockBadge installationId={installationId} requiredTier="plus" />
            )}
            <Button disabled={!billing.features.ciTokens} onClick={() => setCreating(true)}>
              <KeyRound />
              New CI token
            </Button>
          </div>
        }
      />

      <DataTable
        data={tokens}
        columns={columns}
        searchPlaceholder="Search active tokens"
        empty={
          <EmptyState
            icon={KeyRound}
            title="No CLI tokens yet"
            description="Sign in from the CLI to create a personal token, or create a CI token above."
          />
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">MCP server for AI coding agents</CardTitle>
          <CardDescription>
            Expose cucabot&apos;s code review, code graph, security scan, and codebase Q&amp;A
            directly as tools in Claude Code, Cursor, Codex, or Windsurf.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <CopySnippet
            label="MCP stdio config (~/.cursor/mcp.json or Claude Code)"
            command={JSON.stringify(
              {
                mcpServers: {
                  [BRAND.cliCommand]: {
                    command: BRAND.cliCommand,
                    args: ["mcp"],
                  },
                },
              },
              null,
              2,
            )}
          />
        </CardContent>
      </Card>

      {creating ? (
        <CreateTokenDialog
          installationId={installationId}
          serverOrigin={origin}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </Page>
  );
}
