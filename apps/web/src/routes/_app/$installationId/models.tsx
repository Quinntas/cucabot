import { formatTimestamp, linkAccount, queryKeys, type SocialProvider } from "@cucabot/client";
import {
  AccountProviderId,
  ApiKeyProviderId,
  type CredentialView,
  oauthProviderFor,
  PROVIDER_LABELS,
  requiresApiKey,
  requiresBaseUrl,
} from "@cucabot/contract";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@cucabot/ui/components/dropdown-menu";
import { FieldGroup } from "@cucabot/ui/components/field";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute } from "@tanstack/react-router";
import { Schema } from "effect";
import { Cpu, KeyRound, MoreHorizontal, Star, Trash2, UserRound } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { GitHubIcon, GoogleIcon } from "#components/provider-icons";
import { EmptyState } from "#components/states";

export const Route = createFileRoute("/_app/$installationId/models")({
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(context.queries.credentials(params.installationId)),
  head: () => ({ meta: [{ title: "Models · cucabot" }] }),
  component: ModelsPage,
});

type Dialogs = "api-key" | "account" | null;

const providerOptions = (providers: ReadonlyArray<keyof typeof PROVIDER_LABELS>) =>
  providers.map((provider) => ({ value: provider, label: PROVIDER_LABELS[provider] }));

function useCredentialsInvalidation() {
  const { installationId } = Route.useParams();
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queryKeys.credentials(installationId) });
}

const ApiKeyForm = Schema.Struct({
  provider: ApiKeyProviderId,
  label: Schema.NonEmptyString,
  apiKey: Schema.String,
  baseUrl: Schema.String,
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.String,
  makeDefault: Schema.Boolean,
});
const ApiKeySchema = Schema.toStandardSchemaV1(ApiKeyForm);

const apiKeyDefaults: typeof ApiKeyForm.Encoded = {
  provider: "openai",
  label: "",
  apiKey: "",
  baseUrl: "",
  reviewModel: "",
  fastModel: "",
  makeDefault: false,
};

function ApiKeyDialog({ onClose }: { readonly onClose: () => void }) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useCredentialsInvalidation();
  const form = useAppForm({
    defaultValues: apiKeyDefaults,
    validators: { onChange: ApiKeySchema },
    onSubmit: async ({ value }) => {
      if (requiresApiKey(value.provider) && value.apiKey === "") {
        toast.error(`${PROVIDER_LABELS[value.provider]} needs an API key`);
        return;
      }
      if (requiresBaseUrl(value.provider) && value.baseUrl === "") {
        toast.error("OpenAI-compatible providers need a base URL");
        return;
      }
      await api.addApiKeyCredential(installationId, {
        provider: value.provider,
        label: value.label,
        reviewModel: value.reviewModel,
        makeDefault: value.makeDefault,
        ...(value.apiKey === "" ? {} : { apiKey: value.apiKey }),
        ...(value.baseUrl === "" ? {} : { baseUrl: value.baseUrl }),
        ...(value.fastModel === "" ? {} : { fastModel: value.fastModel }),
      });
      await invalidate();
      toast.success("Credential added");
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add API key</DialogTitle>
          <DialogDescription>Keys are encrypted at rest and never shown again.</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField name="provider">
              {(field) => (
                <field.SelectField
                  label="Provider"
                  options={providerOptions(ApiKeyProviderId.literals)}
                />
              )}
            </form.AppField>
            <form.AppField name="label">
              {(field) => <field.TextField label="Label" placeholder="OpenAI · production" />}
            </form.AppField>
            <form.AppField name="apiKey">
              {(field) => <field.TextField label="API key" type="password" placeholder="sk-…" />}
            </form.AppField>
            <form.Subscribe selector={(state) => state.values.provider}>
              {(provider) =>
                provider === "openai-compatible" || provider === "ollama" ? (
                  <form.AppField name="baseUrl">
                    {(field) => (
                      <field.TextField
                        label="Base URL"
                        type="url"
                        placeholder={
                          provider === "ollama" ? "http://localhost:11434/v1" : "https://…/v1"
                        }
                      />
                    )}
                  </form.AppField>
                ) : null
              }
            </form.Subscribe>
            <div className="grid gap-4 sm:grid-cols-2">
              <form.AppField name="reviewModel">
                {(field) => (
                  <field.TextField label="Review model" description="Used for reviews and fixes." />
                )}
              </form.AppField>
              <form.AppField name="fastModel">
                {(field) => (
                  <field.TextField
                    label="Fast model"
                    description="Summaries and notes (optional)."
                  />
                )}
              </form.AppField>
            </div>
            <form.AppField name="makeDefault">
              {(field) => (
                <field.SwitchField label="Make default" description="Use for every repository." />
              )}
            </form.AppField>
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Add credential" pendingLabel="Adding…" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const AccountForm = Schema.Struct({
  provider: AccountProviderId,
  label: Schema.NonEmptyString,
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.String,
  project: Schema.String,
  location: Schema.String,
  makeDefault: Schema.Boolean,
});
const AccountSchema = Schema.toStandardSchemaV1(AccountForm);

const accountDefaults: typeof AccountForm.Encoded = {
  provider: "github-models",
  label: "",
  reviewModel: "",
  fastModel: "",
  project: "",
  location: "global",
  makeDefault: false,
};

function AccountDialog({
  linked,
  onClose,
}: {
  readonly linked: ReadonlySet<string>;
  readonly onClose: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useCredentialsInvalidation();
  const form = useAppForm({
    defaultValues: accountDefaults,
    validators: { onChange: AccountSchema },
    onSubmit: async ({ value }) => {
      if (value.provider === "vertex" && value.project === "") {
        toast.error("Vertex AI needs a Google Cloud project");
        return;
      }
      await api.addAccountCredential(installationId, {
        provider: value.provider,
        label: value.label,
        reviewModel: value.reviewModel,
        makeDefault: value.makeDefault,
        ...(value.fastModel === "" ? {} : { fastModel: value.fastModel }),
        ...(value.provider === "vertex"
          ? { options: { project: value.project, location: value.location || "global" } }
          : {}),
      });
      await invalidate();
      toast.success("Account credential added");
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Use my account</DialogTitle>
          <DialogDescription>
            Reviews call the model with your signed-in account. Tokens refresh automatically.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField name="provider">
              {(field) => (
                <field.SelectField
                  label="Provider"
                  options={providerOptions(AccountProviderId.literals)}
                />
              )}
            </form.AppField>
            <form.Subscribe selector={(state) => state.values.provider}>
              {(provider) =>
                linked.has(oauthProviderFor(provider)) ? null : (
                  <p className="rounded-md bg-warning/10 p-3 text-[13px] text-warning">
                    Connect your {oauthProviderFor(provider) === "github" ? "GitHub" : "Google"}{" "}
                    account first (Connected accounts, above).
                  </p>
                )
              }
            </form.Subscribe>
            <form.AppField name="label">
              {(field) => <field.TextField label="Label" placeholder="GitHub Models · me" />}
            </form.AppField>
            <div className="grid gap-4 sm:grid-cols-2">
              <form.AppField name="reviewModel">
                {(field) => <field.TextField label="Review model" placeholder="openai/gpt-4.1" />}
              </form.AppField>
              <form.AppField name="fastModel">
                {(field) => <field.TextField label="Fast model" />}
              </form.AppField>
            </div>
            <form.Subscribe selector={(state) => state.values.provider}>
              {(provider) =>
                provider === "vertex" ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <form.AppField name="project">
                      {(field) => (
                        <field.TextField label="Google Cloud project" placeholder="my-project" />
                      )}
                    </form.AppField>
                    <form.AppField name="location">
                      {(field) => <field.TextField label="Location" placeholder="global" />}
                    </form.AppField>
                  </div>
                ) : null
              }
            </form.Subscribe>
            <form.AppField name="makeDefault">
              {(field) => <field.SwitchField label="Make default" />}
            </form.AppField>
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Add credential" pendingLabel="Adding…" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CredentialActions({
  credential,
  isAdmin,
}: {
  readonly credential: CredentialView;
  readonly isAdmin: boolean;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useCredentialsInvalidation();
  const [confirming, setConfirming] = useState(false);
  const setDefault = useMutation({
    mutationFn: () => api.setDefaultCredential(installationId, credential.id),
    onSuccess: async () => {
      await invalidate();
      toast.success(`${credential.label} is now the default`);
    },
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: () => api.removeCredential(installationId, credential.id),
    onSuccess: async () => {
      await invalidate();
      toast.success("Credential removed");
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Credential actions"
            disabled={!isAdmin}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={credential.isDefault} onSelect={() => setDefault.mutate()}>
            <Star />
            Make default
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
            <Trash2 />
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove credential {credential.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              Reviews using it fall back to the default credential, or to the server's fallback
              model.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const helper = createColumnHelper<DataTableFeatures, CredentialView>();

const credentialColumns = (isAdmin: boolean) =>
  helper.columns([
    helper.accessor("label", {
      header: "Label",
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2 font-medium">
          {row.original.label}
          {row.original.isDefault ? <Badge className="h-5">Default</Badge> : null}
        </span>
      ),
    }),
    helper.accessor((credential) => PROVIDER_LABELS[credential.provider], {
      id: "provider",
      header: "Provider",
    }),
    helper.accessor("kind", {
      header: "Access",
      cell: ({ getValue }) => (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          {getValue() === "account" ? (
            <UserRound className="size-3.5" />
          ) : (
            <KeyRound className="size-3.5" />
          )}
          {getValue() === "account" ? "Your account" : "API key"}
        </span>
      ),
    }),
    helper.accessor("reviewModel", {
      header: "Models",
      cell: ({ row }) => (
        <span className="font-mono text-xs">
          {row.original.reviewModel}
          {row.original.fastModel === null ? "" : ` · ${row.original.fastModel}`}
        </span>
      ),
    }),
    helper.accessor("createdAt", {
      header: "Added",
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
          <CredentialActions credential={row.original} isAdmin={isAdmin} />
        </div>
      ),
    }),
  ]);

function AccountRow({
  icon,
  name,
  detail,
  connected,
  onConnect,
}: {
  readonly icon: ReactNode;
  readonly name: string;
  readonly detail: string;
  readonly connected: boolean;
  readonly onConnect: () => void;
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border p-3">
      <div className="flex size-9 items-center justify-center rounded-md bg-muted">{icon}</div>
      <div className="flex-1">
        <p className="text-sm font-medium">{name}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      {connected ? (
        <Badge variant="outline" className="border-transparent bg-success/15 text-success">
          Connected
        </Badge>
      ) : (
        <Button size="sm" variant="outline" onClick={onConnect}>
          Connect
        </Button>
      )}
    </div>
  );
}

function ModelsPage() {
  const { installationId } = Route.useParams();
  const { queries, isAdmin, me, authClient } = Route.useRouteContext();
  const { data } = useSuspenseQuery(queries.credentials(installationId));
  const [dialog, setDialog] = useState<Dialogs>(null);
  const columns = useMemo(() => credentialColumns(isAdmin), [isAdmin]);
  const linked = useMemo(() => new Set(me.linkedAccounts.map((account) => account.provider)), [me]);
  const connect = (provider: SocialProvider) =>
    void linkAccount(authClient, provider, window.location.pathname);

  return (
    <Page>
      <PageHeader
        title="Models"
        description="Bring your own API key, or let cucabot use your GitHub or Google account. Only official provider APIs are used."
        actions={
          <>
            <AdminButton isAdmin={isAdmin} variant="outline" onClick={() => setDialog("account")}>
              <UserRound />
              Use my account
            </AdminButton>
            <AdminButton isAdmin={isAdmin} onClick={() => setDialog("api-key")}>
              <KeyRound />
              Add API key
            </AdminButton>
          </>
        }
      />
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Connected accounts</CardTitle>
          <CardDescription>Sign-ins that can power account-based credentials.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-2">
          <AccountRow
            icon={<GitHubIcon className="size-4" />}
            name="GitHub"
            detail="GitHub Models through your GitHub account"
            connected={linked.has("github")}
            onConnect={() => connect("github")}
          />
          <AccountRow
            icon={<GoogleIcon className="size-4" />}
            name="Google"
            detail="Vertex AI with your Google Cloud project"
            connected={linked.has("google")}
            onConnect={() => connect("google")}
          />
        </CardContent>
      </Card>
      <DataTable
        data={data}
        columns={columns}
        empty={
          <EmptyState
            icon={Cpu}
            title="No model configured"
            description="Add an API key or use your account. Until then, reviews use the server's fallback model (if any)."
          />
        }
      />
      {dialog === "api-key" ? <ApiKeyDialog onClose={() => setDialog(null)} /> : null}
      {dialog === "account" ? (
        <AccountDialog linked={linked} onClose={() => setDialog(null)} />
      ) : null}
    </Page>
  );
}
