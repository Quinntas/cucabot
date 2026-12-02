import { formatTimestamp, queryKeys } from "@cucabot/client";
import {
  BRAND,
  CLI_ENV_API_KEY,
  CLI_ENV_API_URL,
  cliInstallCommand,
  type CliTokenView,
} from "@cucabot/contract";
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
import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";
import { Check, Copy, KeyRound, Sparkles, Terminal, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { FeatureLockBadge } from "#components/billing-banner";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { EmptyState } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/cli")({
  loader: ({ context }) => context.queryClient.ensureQueryData(context.queries.cliTokens()),
  head: () => ({ meta: [{ title: `CLI & Skill · ${BRAND.displayName}` }] }),
  component: CliPage,
});

function CopySnippet({ label, command }: { readonly label: string; readonly command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(command);
    setCopied(true);
    toast.success(`Copied ${label}`);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex items-start gap-2 rounded-lg border bg-muted/60 px-3 py-2">
        <code className="min-w-0 flex-1 break-all font-mono text-xs leading-relaxed whitespace-pre-wrap">
          {command}
        </code>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="shrink-0"
          aria-label={`Copy ${label}`}
          onClick={() => void copy()}
        >
          {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        </Button>
      </div>
    </div>
  );
}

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
        title="CLI & Agent Skill"
        description={`Run ${BRAND.displayName} reviews, summaries, security scans, and code-graph queries from your terminal or coding agent.`}
        actions={
          <div className="flex items-center gap-2">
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

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Terminal className="size-4" />
              Install &amp; authenticate the CLI (Bun)
            </CardTitle>
            <CardDescription>
              Thin client only — all reviews, guidelines, memories, and models execute on this
              server.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <CopySnippet label="1. Install CLI" command={cliInstallCommand()} />
            <CopySnippet
              label="2. Log in once in your browser"
              command={`${BRAND.cliCommand} login --server ${origin}`}
            />
            <CopySnippet
              label="3. Review local changes or branch"
              command={`${BRAND.cliCommand} review --branch origin/main`}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="size-4" />
              Install the Agent Skill
            </CardTitle>
            <CardDescription>
              Works with Claude Code, Cursor, Antigravity, Codex, and T3 Code. Ask your agent to
              &ldquo;review my changes&rdquo; and it will install, run, and help fix findings.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <CopySnippet
              label="Claude Code marketplace"
              command={`claude plugin marketplace add ${BRAND.githubRepo} && claude plugin install ${BRAND.name}@${BRAND.name}`}
            />
            <CopySnippet
              label="Or run the bundled installer script with Bun"
              command={`bun skills/${BRAND.name}/scripts/install.ts`}
            />
          </CardContent>
        </Card>
      </div>

      <DataTable
        data={tokens}
        columns={columns}
        searchPlaceholder="Search active tokens"
        empty={
          <EmptyState
            icon={KeyRound}
            title="No CLI tokens yet"
            description={`Run \`${BRAND.cliCommand} login --server ${origin}\` or create a CI token above.`}
          />
        }
      />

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
