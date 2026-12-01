import { formatTimestamp, linkAccount, queryKeys, type SocialProvider } from "@cucabot/client";
import {
  AccountProviderId,
  ApiKeyProviderId,
  type CredentialView,
  defaultRepoConfig,
  oauthProviderFor,
  PROVIDER_LABELS,
  PROVIDER_MODELS,
  type ProviderId,
  RepoConfig,
  requiresApiKey,
  requiresBaseUrl,
  type ScopedSettingsView,
  VERTEX_LOCATIONS,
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
  DropdownMenuTrigger,
} from "@cucabot/ui/components/dropdown-menu";
import { FieldGroup } from "@cucabot/ui/components/field";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { createFileRoute } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import { Cpu, KeyRound, MoreHorizontal, Star, Trash2, UserRound } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { Page, PageHeader } from "#components/page";
import { GitHubIcon, GoogleIcon } from "#components/provider-icons";
import { EmptyState } from "#components/states";
import { ScopeSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/models")({
  validateSearch: ScopeSearch,
  loaderDeps: ({ search }) => ({ repo: search.repo }),
  loader: ({ context, params, deps }) =>
    Promise.all([
      context.queryClient.ensureQueryData(
        context.queries.credentials(params.installationId, deps.repo),
      ),
      context.queryClient.ensureQueryData(
        context.queries.settings(params.installationId, deps.repo),
      ),
    ]),
  head: () => ({ meta: [{ title: "Models · cucabot" }] }),
  component: ModelsPage,
});

type Dialogs = "api-key" | "account" | null;

const providerOptions = (providers: ReadonlyArray<keyof typeof PROVIDER_LABELS>) =>
  providers.map((provider) => ({ value: provider, label: PROVIDER_LABELS[provider] }));

const defaultModelFor = (provider: ProviderId, tier: "review" | "fast"): string => {
  const models = PROVIDER_MODELS[provider];
  const match =
    models.find((item) => item.tier === tier) ?? models.find((item) => item.tier === "both");
  return match?.id ?? models[0]?.id ?? "";
};

function useInvalidateModels() {
  const { installationId } = Route.useParams();
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.credentialsAll(installationId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) }),
    ]);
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
  provider: "gemini",
  label: "Google Gemini",
  apiKey: "",
  baseUrl: "",
  reviewModel: defaultModelFor("gemini", "review"),
  fastModel: defaultModelFor("gemini", "fast"),
  makeDefault: true,
};

function ApiKeyDialog({
  repoId,
  repoName,
  onClose,
}: {
  readonly repoId: number | undefined;
  readonly repoName: string | undefined;
  readonly onClose: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidateModels();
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
        ...(repoId === undefined ? {} : { repoId }),
        provider: value.provider,
        label: value.label,
        reviewModel: value.reviewModel,
        makeDefault: value.makeDefault,
        ...(value.apiKey === "" ? {} : { apiKey: value.apiKey }),
        ...(value.baseUrl === "" ? {} : { baseUrl: value.baseUrl }),
        ...(value.fastModel === "" ? {} : { fastModel: value.fastModel }),
      });
      await invalidate();
      toast.success(
        repoName === undefined ? "Org credential added" : `Credential added for ${repoName}`,
      );
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Add API key {repoName === undefined ? "(All repositories)" : `(${repoName})`}
          </DialogTitle>
          <DialogDescription>Keys are encrypted at rest and never shown again.</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField
              name="provider"
              listeners={{
                onChange: ({ value }) => {
                  form.setFieldValue("label", PROVIDER_LABELS[value]);
                  form.setFieldValue("reviewModel", defaultModelFor(value, "review"));
                  form.setFieldValue("fastModel", defaultModelFor(value, "fast"));
                },
              }}
            >
              {(field) => (
                <field.SelectField
                  label="Provider"
                  options={providerOptions(ApiKeyProviderId.literals)}
                />
              )}
            </form.AppField>
            <form.AppField name="label">
              {(field) => <field.TextField label="Label" placeholder="Gemini · production" />}
            </form.AppField>
            <form.Subscribe selector={(state) => state.values.provider}>
              {(provider) => (
                <>
                  {requiresApiKey(provider) ? (
                    <form.AppField name="apiKey">
                      {(field) => (
                        <field.TextField label="API key" type="password" placeholder="sk-…" />
                      )}
                    </form.AppField>
                  ) : null}
                  {provider === "openai-compatible" || provider === "ollama" ? (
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
                  ) : null}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <form.AppField name="reviewModel">
                      {(field) => (
                        <field.ModelComboboxField
                          label="Review model"
                          description="Reviews, Q&A, and fixes."
                          provider={provider}
                          tier="review"
                        />
                      )}
                    </form.AppField>
                    <form.AppField name="fastModel">
                      {(field) => (
                        <field.ModelComboboxField
                          label="Fast model"
                          description="Summaries and notes (optional)."
                          provider={provider}
                          tier="fast"
                          allowEmpty
                        />
                      )}
                    </form.AppField>
                  </div>
                </>
              )}
            </form.Subscribe>
            <form.AppField name="makeDefault">
              {(field) => (
                <field.SwitchField
                  label="Make default"
                  description={
                    repoName === undefined
                      ? "Default credential for all repositories."
                      : `Default credential for ${repoName}.`
                  }
                />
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
  label: "GitHub Models",
  reviewModel: defaultModelFor("github-models", "review"),
  fastModel: defaultModelFor("github-models", "fast"),
  project: "",
  location: "global",
  makeDefault: true,
};

function AccountDialog({
  repoId,
  repoName,
  linked,
  onClose,
}: {
  readonly repoId: number | undefined;
  readonly repoName: string | undefined;
  readonly linked: ReadonlySet<string>;
  readonly onClose: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidateModels();
  const form = useAppForm({
    defaultValues: accountDefaults,
    validators: { onChange: AccountSchema },
    onSubmit: async ({ value }) => {
      if (value.provider === "vertex" && value.project === "") {
        toast.error("Vertex AI needs a Google Cloud project");
        return;
      }
      await api.addAccountCredential(installationId, {
        ...(repoId === undefined ? {} : { repoId }),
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
          <DialogTitle>
            Use connected account {repoName === undefined ? "(All repositories)" : `(${repoName})`}
          </DialogTitle>
          <DialogDescription>
            Uses your signed-in GitHub or Google OAuth token (official API routes only).
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField
              name="provider"
              listeners={{
                onChange: ({ value }) => {
                  form.setFieldValue("label", PROVIDER_LABELS[value]);
                  form.setFieldValue("reviewModel", defaultModelFor(value, "review"));
                  form.setFieldValue("fastModel", defaultModelFor(value, "fast"));
                },
              }}
            >
              {(field) => (
                <field.SelectField
                  label="Provider"
                  options={providerOptions(AccountProviderId.literals)}
                />
              )}
            </form.AppField>
            <form.Subscribe selector={(state) => state.values.provider}>
              {(provider) => {
                const oauth = oauthProviderFor(provider);
                const connected = linked.has(oauth);
                return (
                  <>
                    {connected ? null : (
                      <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-foreground">
                        Connect your {oauth === "github" ? "GitHub" : "Google"} account above before
                        saving this credential.
                      </p>
                    )}
                    <form.AppField name="label">
                      {(field) => <field.TextField label="Label" />}
                    </form.AppField>
                    {provider === "vertex" ? (
                      <div className="grid gap-4 sm:grid-cols-2">
                        <form.AppField name="project">
                          {(field) => (
                            <field.TextField label="GCP project ID" placeholder="my-gcp-project" />
                          )}
                        </form.AppField>
                        <form.AppField name="location">
                          {(field) => (
                            <field.SelectField label="Region" options={VERTEX_LOCATIONS} />
                          )}
                        </form.AppField>
                      </div>
                    ) : null}
                    <div className="grid gap-4 sm:grid-cols-2">
                      <form.AppField name="reviewModel">
                        {(field) => (
                          <field.ModelComboboxField
                            label="Review model"
                            description="Reviews, Q&A, and fixes."
                            provider={provider}
                            tier="review"
                          />
                        )}
                      </form.AppField>
                      <form.AppField name="fastModel">
                        {(field) => (
                          <field.ModelComboboxField
                            label="Fast model"
                            description="Summaries and notes (optional)."
                            provider={provider}
                            tier="fast"
                            allowEmpty
                          />
                        )}
                      </form.AppField>
                    </div>
                  </>
                );
              }}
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

function ConnectedAccountCard({
  provider,
  title,
  description,
  icon,
  connected,
}: {
  readonly provider: SocialProvider;
  readonly title: string;
  readonly description: string;
  readonly icon: ReactNode;
  readonly connected: boolean;
}) {
  const { authClient } = Route.useRouteContext();
  const [connecting, setConnecting] = useState(false);
  const connect = async () => {
    setConnecting(true);
    try {
      await linkAccount(authClient, provider, window.location.pathname + window.location.search);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not connect account");
      setConnecting(false);
    }
  };
  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-3 space-y-0">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          {icon}
        </div>
        <div className="flex-1">
          <CardTitle className="flex items-center gap-2 text-sm">
            {title}
            {connected ? (
              <Badge variant="outline" className="border-transparent bg-success/15 text-success">
                Connected
              </Badge>
            ) : null}
          </CardTitle>
          <CardDescription className="text-xs">{description}</CardDescription>
        </div>
        <Button size="sm" variant="outline" disabled={connecting} onClick={() => void connect()}>
          {connected ? "Reconnect" : "Connect"}
        </Button>
      </CardHeader>
    </Card>
  );
}

const decodeConfig = Schema.decodeUnknownOption(RepoConfig);
const encodeConfig = Schema.encodeSync(RepoConfig);

function ModelOverridesCard({
  installationId,
  repoId,
  repoName,
  scoped,
  credentials,
  isAdmin,
}: {
  readonly installationId: number;
  readonly repoId: number | undefined;
  readonly repoName: string | undefined;
  readonly scoped: ScopedSettingsView;
  readonly credentials: ReadonlyArray<CredentialView>;
  readonly isAdmin: boolean;
}) {
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidateModels();
  const config = Option.getOrElse(
    decodeConfig(scoped.effective.defaults ?? {}),
    () => defaultRepoConfig,
  );
  const activeCred =
    credentials.find((item) => repoId !== undefined && item.repoId === repoId && item.isDefault) ??
    credentials.find((item) => item.repoId === null && item.isDefault) ??
    credentials[0];
  const provider: ProviderId = activeCred?.provider ?? "gemini";

  const form = useAppForm({
    defaultValues: {
      review: config.models.review ?? "",
      fast: config.models.fast ?? "",
    },
    onSubmit: async ({ value }) => {
      const next = decodeConfig({
        ...config,
        models: {
          ...(value.review === "" ? {} : { review: value.review }),
          ...(value.fast === "" ? {} : { fast: value.fast }),
        },
      });
      if (Option.isNone(next)) {
        toast.error("Invalid model override");
        return;
      }
      await api.updateSettings(
        installationId,
        {
          ...scoped.settings,
          defaults: { ...scoped.settings.defaults, ...encodeConfig(next.value) },
        },
        repoId,
      );
      await invalidate();
      toast.success("Model overrides saved");
    },
  });

  return (
    <Card>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <CardHeader>
          <CardTitle className="text-base">
            Model overrides {repoName === undefined ? "(All repositories)" : `(${repoName})`}
          </CardTitle>
          <CardDescription>
            Optionally pick a different review or fast model without creating a separate credential.
            Leave empty to use the active credential's models.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <fieldset disabled={!isAdmin}>
            <FieldGroup className="grid gap-4 sm:grid-cols-2">
              <form.AppField name="review">
                {(field) => (
                  <field.ModelComboboxField
                    label="Review model override"
                    provider={provider}
                    tier="review"
                    allowEmpty
                    placeholder="Use default credential model"
                  />
                )}
              </form.AppField>
              <form.AppField name="fast">
                {(field) => (
                  <field.ModelComboboxField
                    label="Fast model override"
                    provider={provider}
                    tier="fast"
                    allowEmpty
                    placeholder="Use default credential fast model"
                  />
                )}
              </form.AppField>
            </FieldGroup>
          </fieldset>
        </CardContent>
        {isAdmin ? (
          <CardFooter className="justify-end border-t pt-6">
            <form.AppForm>
              <form.SubmitButton label="Save overrides" />
            </form.AppForm>
          </CardFooter>
        ) : null}
      </form>
    </Card>
  );
}

const helper = createColumnHelper<DataTableFeatures, CredentialView>();

const credentialColumns = (
  isAdmin: boolean,
  repo: number | undefined,
  onMakeDefault: (id: string) => void,
  onRemove: (credential: CredentialView) => void,
) =>
  helper.columns([
    helper.accessor("label", {
      header: "Credential",
      cell: ({ row }) => {
        const inherited = repo !== undefined && row.original.repoId === null;
        return (
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="font-medium">{row.original.label}</span>
              {row.original.isDefault ? (
                <Badge variant="outline" className="border-transparent bg-brand-soft text-xs">
                  Default
                </Badge>
              ) : null}
              {inherited ? (
                <Badge variant="outline" className="text-[11px] text-muted-foreground">
                  Inherited from org
                </Badge>
              ) : null}
            </div>
            <span className="text-xs text-muted-foreground">
              {PROVIDER_LABELS[row.original.provider]} ·{" "}
              {row.original.kind === "account" ? "Connected account" : "API key"}
            </span>
          </div>
        );
      },
    }),
    helper.accessor("reviewModel", {
      header: "Review model",
      cell: ({ getValue }) => <span className="font-mono text-xs">{getValue()}</span>,
    }),
    helper.accessor((credential) => credential.fastModel ?? "", {
      id: "fastModel",
      header: "Fast model",
      cell: ({ getValue }) => (
        <span className="font-mono text-xs text-muted-foreground">{getValue() || "—"}</span>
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
      cell: ({ row }) => {
        const inherited = repo !== undefined && row.original.repoId === null;
        return (
          <div className="flex justify-end">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Credential actions"
                  disabled={!isAdmin || inherited}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  disabled={row.original.isDefault}
                  onSelect={() => onMakeDefault(row.original.id)}
                >
                  <Star />
                  Set as default
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onSelect={() => onRemove(row.original)}>
                  <Trash2 />
                  Remove
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    }),
  ]);

function ModelsPage() {
  const { installationId } = Route.useParams();
  const { repo } = Route.useSearch();
  const { queries, api, me, isAdmin } = Route.useRouteContext();
  const invalidate = useInvalidateModels();
  const { data: credentials } = useSuspenseQuery(queries.credentials(installationId, repo));
  const { data: scoped } = useSuspenseQuery(queries.settings(installationId, repo));
  const { data: repositories } = useSuspenseQuery(queries.repositories(installationId));
  const activeRepo = repositories.find((candidate) => candidate.id === repo);
  const repoName = activeRepo === undefined ? undefined : `${activeRepo.owner}/${activeRepo.name}`;

  const [dialog, setDialog] = useState<Dialogs>(null);
  const [removing, setRemoving] = useState<CredentialView | null>(null);
  const linked = useMemo(
    () => new Set(me.linkedAccounts.map((account) => account.provider)),
    [me.linkedAccounts],
  );

  const makeDefault = useMutation({
    mutationFn: (credentialId: string) => api.setDefaultCredential(installationId, credentialId),
    onSuccess: async () => {
      await invalidate();
      toast.success("Default model updated");
    },
    onError: (error) => toast.error(error.message),
  });

  const remove = useMutation({
    mutationFn: (credentialId: string) => api.removeCredential(installationId, credentialId),
    onSuccess: async () => {
      await invalidate();
      toast.success("Credential removed");
      setRemoving(null);
    },
    onError: (error) => toast.error(error.message),
  });

  const columns = useMemo(
    () => credentialColumns(isAdmin, repo, (id) => makeDefault.mutate(id), setRemoving),
    [isAdmin, makeDefault, repo],
  );

  return (
    <Page>
      <PageHeader
        title="Models"
        description={
          repoName === undefined
            ? "Organization-wide model credentials (BYOK API keys or your GitHub / Google account)."
            : `Model credentials for ${repoName}. Repository credentials override organization defaults.`
        }
        actions={
          <div className="flex items-center gap-2">
            <AdminButton isAdmin={isAdmin} variant="outline" onClick={() => setDialog("account")}>
              <UserRound />
              Use account
            </AdminButton>
            <AdminButton isAdmin={isAdmin} onClick={() => setDialog("api-key")}>
              <KeyRound />
              Add API key
            </AdminButton>
          </div>
        }
      />

      <div className="grid gap-4 md:grid-cols-2">
        <ConnectedAccountCard
          provider="github"
          title="GitHub Models"
          description="Use models via your signed-in GitHub account."
          icon={<GitHubIcon className="size-5" />}
          connected={linked.has("github")}
        />
        <ConnectedAccountCard
          provider="google"
          title="Google Vertex AI"
          description="Use Gemini models through your Google Cloud project."
          icon={<GoogleIcon className="size-5" />}
          connected={linked.has("google")}
        />
      </div>

      <DataTable
        data={credentials}
        columns={columns}
        searchPlaceholder="Search credentials"
        empty={
          <EmptyState
            icon={Cpu}
            title="No models configured yet"
            description="Add an API key (Gemini, OpenAI, Anthropic, OpenRouter, Ollama) or connect your GitHub / Google account."
          />
        }
      />

      <ModelOverridesCard
        key={`${repo ?? "all"}-${JSON.stringify(scoped.effective.defaults ?? {})}`}
        installationId={installationId}
        repoId={activeRepo?.id}
        repoName={repoName}
        scoped={scoped}
        credentials={credentials}
        isAdmin={isAdmin}
      />

      {dialog === "api-key" ? (
        <ApiKeyDialog repoId={activeRepo?.id} repoName={repoName} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "account" ? (
        <AccountDialog
          repoId={activeRepo?.id}
          repoName={repoName}
          linked={linked}
          onClose={() => setDialog(null)}
        />
      ) : null}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.label}?</AlertDialogTitle>
            <AlertDialogDescription>
              The stored key or account binding will be deleted immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={() => (removing === null ? undefined : remove.mutate(removing.id))}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Page>
  );
}
