import { formatTimestamp, linkAccount, queryKeys, type SocialProvider } from "@cucabot/client";
import {
  AccountProviderId,
  ApiKeyProviderId,
  type ConnectProviderId,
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
import {
  Cpu,
  ExternalLink,
  KeyRound,
  MoreHorizontal,
  Network,
  Sparkles,
  Star,
  Trash2,
  UserRound,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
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

type Dialogs = "api-key" | "account" | "chatgpt" | "openrouter" | null;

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

const ConnectForm = Schema.Struct({
  label: Schema.NonEmptyString,
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.String,
  redirectUrl: Schema.String,
  makeDefault: Schema.Boolean,
});
const ConnectSchema = Schema.toStandardSchemaV1(ConnectForm);

const connectDefaults = (provider: ConnectProviderId): typeof ConnectForm.Encoded => ({
  label: provider === "chatgpt" ? "ChatGPT plan" : "OpenRouter",
  reviewModel: defaultModelFor(provider, "review"),
  fastModel: defaultModelFor(provider, "fast"),
  redirectUrl: "",
  makeDefault: true,
});

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message !== "" ? error.message : fallback;

/** Session storage key holding an OpenRouter connect flow across the redirect. */
const OPENROUTER_PENDING_KEY = "cucabot.connect.openrouter";

const PendingOpenRouter = Schema.Struct({
  installationId: Schema.Number,
  session: Schema.String,
  repoId: Schema.optionalKey(Schema.Number),
  label: Schema.String,
  reviewModel: Schema.String,
  fastModel: Schema.optionalKey(Schema.String),
  makeDefault: Schema.Boolean,
});
type PendingOpenRouter = typeof PendingOpenRouter.Type;
const decodePendingOpenRouter = Schema.decodeUnknownOption(
  Schema.fromJsonString(PendingOpenRouter),
);

const readPendingOpenRouter = (): PendingOpenRouter | undefined => {
  try {
    const raw = window.sessionStorage.getItem(OPENROUTER_PENDING_KEY);
    return raw === null ? undefined : Option.getOrUndefined(decodePendingOpenRouter(raw));
  } catch {
    return undefined;
  }
};

const writePendingOpenRouter = (pending: PendingOpenRouter | undefined) => {
  try {
    if (pending === undefined) {
      window.sessionStorage.removeItem(OPENROUTER_PENDING_KEY);
    } else {
      window.sessionStorage.setItem(OPENROUTER_PENDING_KEY, JSON.stringify(pending));
    }
  } catch {
    // Storage can be unavailable (private windows); the flow then needs a retry.
  }
};

const CONNECT_CALLBACK_PARAMS = ["code", "cucabot_state", "connect"] as const;

/** Finishes an OpenRouter connect flow when the browser lands back on this page. */
function useCompleteOpenRouterConnect() {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidateModels();
  const started = useRef(false);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (started.current || url.searchParams.get("connect") !== "openrouter") {
      return;
    }
    started.current = true;
    const pending = readPendingOpenRouter();
    writePendingOpenRouter(undefined);
    const redirectUrl = url.toString();
    for (const param of CONNECT_CALLBACK_PARAMS) {
      url.searchParams.delete(param);
    }
    window.history.replaceState(window.history.state, "", url.toString());
    if (pending === undefined || pending.installationId !== installationId) {
      toast.error("OpenRouter sign-in expired. Start again from Connect OpenRouter.");
      return;
    }
    const complete = async () => {
      try {
        await api.completeConnect(installationId, {
          provider: "openrouter",
          session: pending.session,
          redirectUrl,
          label: pending.label,
          reviewModel: pending.reviewModel,
          makeDefault: pending.makeDefault,
          ...(pending.repoId === undefined ? {} : { repoId: pending.repoId }),
          ...(pending.fastModel === undefined ? {} : { fastModel: pending.fastModel }),
        });
        await invalidate();
        toast.success("OpenRouter connected");
      } catch (error) {
        toast.error(errorMessage(error, "Could not connect OpenRouter"));
      }
    };
    void complete();
  }, [api, installationId, invalidate]);
}

function ConnectModelFields({
  form,
  provider,
}: {
  readonly form: ReturnType<typeof useConnectForm>;
  readonly provider: ConnectProviderId;
}) {
  return (
    <>
      <form.AppField name="label">{(field) => <field.TextField label="Label" />}</form.AppField>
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
      <form.AppField name="makeDefault">
        {(field) => <field.SwitchField label="Make default" />}
      </form.AppField>
    </>
  );
}

function useConnectForm(
  provider: ConnectProviderId,
  onSubmit: (value: typeof ConnectForm.Type) => Promise<void>,
) {
  return useAppForm({
    defaultValues: connectDefaults(provider),
    validators: { onChange: ConnectSchema },
    onSubmit: ({ value }) => onSubmit(value),
  });
}

function ChatGptDialog({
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
  const [session, setSession] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  const form = useConnectForm("chatgpt", async (value) => {
    if (session === null) {
      toast.error("Sign in with ChatGPT first");
      return;
    }
    if (value.redirectUrl.trim() === "") {
      toast.error("Paste the URL your browser was redirected to");
      return;
    }
    try {
      await api.completeConnect(installationId, {
        provider: "chatgpt",
        session,
        redirectUrl: value.redirectUrl.trim(),
        label: value.label,
        reviewModel: value.reviewModel,
        makeDefault: value.makeDefault,
        ...(repoId === undefined ? {} : { repoId }),
        ...(value.fastModel === "" ? {} : { fastModel: value.fastModel }),
      });
      await invalidate();
      toast.success("ChatGPT plan connected");
      onClose();
    } catch (error) {
      toast.error(errorMessage(error, "Could not connect ChatGPT"));
    }
  });

  const openSignIn = async () => {
    // Open the tab synchronously so popup blockers allow it, then navigate it.
    const tab = window.open("about:blank", "_blank");
    setOpening(true);
    try {
      const started = await api.startConnect(installationId, { provider: "chatgpt" });
      setSession(started.session);
      if (tab === null) {
        window.location.assign(started.authorizeUrl);
      } else {
        tab.opener = null;
        tab.location.href = started.authorizeUrl;
      }
    } catch (error) {
      tab?.close();
      toast.error(errorMessage(error, "Could not start ChatGPT sign-in"));
    } finally {
      setOpening(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Connect ChatGPT plan {repoName === undefined ? "(All repositories)" : `(${repoName})`}
          </DialogTitle>
          <DialogDescription>
            Reviews use your ChatGPT Plus or Pro plan allowance through OpenAI&apos;s official
            &ldquo;Sign in with ChatGPT&rdquo; plan usage. You can cap this app&apos;s weekly share
            in ChatGPT Settings → Usage.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm text-muted-foreground">
              <li>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={opening}
                  onClick={() => void openSignIn()}
                >
                  <ExternalLink />
                  {session === null ? "Sign in with ChatGPT" : "Open sign-in again"}
                </Button>
              </li>
              <li>
                Approve access. Your browser then opens{" "}
                <code className="font-mono text-xs">http://127.0.0.1:1455/auth/callback…</code> and
                shows an error page. That is expected.
              </li>
              <li>Copy the full URL from the address bar and paste it below.</li>
            </ol>
            <form.AppField name="redirectUrl">
              {(field) => (
                <field.TextField
                  label="Redirected URL"
                  placeholder="http://127.0.0.1:1455/auth/callback?code=…"
                />
              )}
            </form.AppField>
            <ConnectModelFields form={form} provider="chatgpt" />
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Connect" pendingLabel="Connecting…" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function OpenRouterDialog({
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
  const form = useConnectForm("openrouter", async (value) => {
    try {
      const callback = new URL(window.location.href);
      callback.searchParams.set("connect", "openrouter");
      const started = await api.startConnect(installationId, {
        provider: "openrouter",
        callbackUrl: callback.toString(),
      });
      writePendingOpenRouter({
        installationId,
        session: started.session,
        label: value.label,
        reviewModel: value.reviewModel,
        makeDefault: value.makeDefault,
        ...(repoId === undefined ? {} : { repoId }),
        ...(value.fastModel === "" ? {} : { fastModel: value.fastModel }),
      });
      window.location.assign(started.authorizeUrl);
    } catch (error) {
      toast.error(errorMessage(error, "Could not start OpenRouter sign-in"));
    }
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            Connect OpenRouter {repoName === undefined ? "(All repositories)" : `(${repoName})`}
          </DialogTitle>
          <DialogDescription>
            Sign in to OpenRouter and approve cucabot. OpenRouter issues an API key billed to your
            OpenRouter account; it is encrypted at rest and never shown again.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <ConnectModelFields form={form} provider="openrouter" />
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Continue to OpenRouter" pendingLabel="Redirecting…" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConnectCard({
  title,
  description,
  icon,
  isAdmin,
  onConnect,
}: {
  readonly title: string;
  readonly description: string;
  readonly icon: ReactNode;
  readonly isAdmin: boolean;
  readonly onConnect: () => void;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-3 space-y-0">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          {icon}
        </div>
        <div className="flex-1">
          <CardTitle className="text-sm">{title}</CardTitle>
          <CardDescription className="text-xs">{description}</CardDescription>
        </div>
        <AdminButton isAdmin={isAdmin} size="sm" variant="outline" onClick={onConnect}>
          Connect
        </AdminButton>
      </CardHeader>
    </Card>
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
              {row.original.kind === "account"
                ? `Connected account${row.original.options["account"] === undefined ? "" : ` · ${row.original.options["account"]}`}`
                : row.original.options["connectedVia"] === "oauth"
                  ? "Connected via OAuth"
                  : "API key"}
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
  useCompleteOpenRouterConnect();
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
            ? "Organization-wide model credentials (BYOK API keys, your GitHub / Google account, or your ChatGPT plan)."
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
        <ConnectCard
          title="ChatGPT plan"
          description="Review with OpenAI models on your ChatGPT Plus or Pro plan."
          icon={<Sparkles className="size-5" />}
          isAdmin={isAdmin}
          onConnect={() => setDialog("chatgpt")}
        />
        <ConnectCard
          title="OpenRouter"
          description="Sign in to OpenRouter instead of pasting an API key."
          icon={<Network className="size-5" />}
          isAdmin={isAdmin}
          onConnect={() => setDialog("openrouter")}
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
            description="Add an API key (Gemini, OpenAI, Anthropic, OpenRouter, OpenCode Go, Ollama), connect your GitHub / Google account, or connect your ChatGPT plan."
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
      {dialog === "chatgpt" ? (
        <ChatGptDialog
          repoId={activeRepo?.id}
          repoName={repoName}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "openrouter" ? (
        <OpenRouterDialog
          repoId={activeRepo?.id}
          repoName={repoName}
          onClose={() => setDialog(null)}
        />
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
