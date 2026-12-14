import { formatTimestamp, linkAccount, queryKeys, type SocialProvider } from "@cucabot/client";
import {
  AccountProviderId,
  ApiKeyProviderId,
  ConnectProviderId,
  type ConnectStartView,
  type CredentialView,
  defaultRepoConfig,
  ModelVariants,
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
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { Option, Schema } from "effect";
import {
  ClipboardPaste,
  Cpu,
  ExternalLink,
  KeyRound,
  MoreHorizontal,
  Pencil,
  Star,
  Trash2,
  Unplug,
  UserRound,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AdminButton } from "#components/admin-button";
import { DataTable, type DataTableFeatures } from "#components/data-table";
import { useAppForm } from "#components/form";
import { ModelVariantSummary, variantsToSave } from "#components/model-variant-picker";
import { Page, PageHeader } from "#components/page";
import {
  GitHubIcon,
  GoogleCloudIcon,
  OpenAIIcon,
  OpenRouterIcon,
  ProviderIcon,
} from "#components/provider-icons";
import { EmptyState } from "#components/states";
import { ModelsSearch } from "#lib/search";

export const Route = createFileRoute("/_app/$installationId/models")({
  validateSearch: ModelsSearch,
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
  return useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.credentialsAll(installationId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.settingsAll(installationId) }),
      ]),
    [installationId, queryClient],
  );
}

const ApiKeyForm = Schema.Struct({
  provider: ApiKeyProviderId,
  label: Schema.NonEmptyString,
  apiKey: Schema.String,
  baseUrl: Schema.String,
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.String,
  variants: ModelVariants,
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
  variants: {},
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
        variants: variantsToSave(
          value.provider,
          value.reviewModel,
          value.fastModel,
          value.variants,
        ),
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
                  form.setFieldValue("variants", {});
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
                          labelAction={
                            <form.AppField name="variants">
                              {(variants) => (
                                <variants.ModelVariantField
                                  provider={provider}
                                  model={field.state.value}
                                  tier="review"
                                />
                              )}
                            </form.AppField>
                          }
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
                          labelAction={
                            <form.Subscribe selector={(state) => state.values.reviewModel}>
                              {(reviewModel) => (
                                <form.AppField name="variants">
                                  {(variants) => (
                                    <variants.ModelVariantField
                                      provider={provider}
                                      model={
                                        field.state.value === "" ? reviewModel : field.state.value
                                      }
                                      tier="fast"
                                    />
                                  )}
                                </form.AppField>
                              )}
                            </form.Subscribe>
                          }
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
  variants: ModelVariants,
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
  variants: {},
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
        variants: variantsToSave(
          value.provider,
          value.reviewModel,
          value.fastModel,
          value.variants,
        ),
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
                  form.setFieldValue("variants", {});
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
                            labelAction={
                              <form.AppField name="variants">
                                {(variants) => (
                                  <variants.ModelVariantField
                                    provider={provider}
                                    model={field.state.value}
                                    tier="review"
                                  />
                                )}
                              </form.AppField>
                            }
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
                            labelAction={
                              <form.Subscribe selector={(state) => state.values.reviewModel}>
                                {(reviewModel) => (
                                  <form.AppField name="variants">
                                    {(variants) => (
                                      <variants.ModelVariantField
                                        provider={provider}
                                        model={
                                          field.state.value === "" ? reviewModel : field.state.value
                                        }
                                        tier="fast"
                                      />
                                    )}
                                  </form.AppField>
                                )}
                              </form.Subscribe>
                            }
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
  variants: ModelVariants,
  makeDefault: Schema.Boolean,
});
const ConnectSchema = Schema.toStandardSchemaV1(ConnectForm);

const CONNECT_LABELS: Readonly<Record<ConnectProviderId, string>> = {
  chatgpt: "ChatGPT plan",
  openrouter: "OpenRouter",
};

const connectDefaults = (provider: ConnectProviderId): typeof ConnectForm.Encoded => ({
  label: CONNECT_LABELS[provider],
  reviewModel: defaultModelFor(provider, "review"),
  fastModel: defaultModelFor(provider, "fast"),
  variants: {},
  makeDefault: true,
});

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error && error.message !== "" ? error.message : fallback;

/** Lets the tab a connect callback lands in tell the tab that started it. */
const CONNECT_CHANNEL = "cucabot.connect";
const isConnectProvider = Schema.is(ConnectProviderId);

const broadcastConnected = (provider: ConnectProviderId) => {
  try {
    const channel = new BroadcastChannel(CONNECT_CHANNEL);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is same-origin and takes no target origin.
    channel.postMessage({ provider });
    channel.close();
  } catch {
    // BroadcastChannel is unavailable in some embedded browsers; the tab still updates itself.
  }
};

/** Calls `onConnected` when another tab finishes a connect flow. */
function useConnectedElsewhere(onConnected: (provider: ConnectProviderId) => void) {
  const callback = useRef(onConnected);
  useEffect(() => {
    callback.current = onConnected;
  });
  useEffect(() => {
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(CONNECT_CHANNEL);
    } catch {
      return;
    }
    channel.addEventListener("message", (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (typeof data === "object" && data !== null && "provider" in data) {
        const provider = data.provider;
        if (isConnectProvider(provider)) {
          callback.current(provider);
        }
      }
    });
    return () => channel.close();
  }, []);
}

/** Shows the outcome a connect callback redirected back with, then clears it from the URL. */
function useConnectOutcome() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const invalidate = useInvalidateModels();
  const { connected, connect_error: connectError } = search;
  useEffect(() => {
    if (connected === undefined && connectError === undefined) {
      return;
    }
    if (connected !== undefined && isConnectProvider(connected)) {
      toast.success(`${CONNECT_LABELS[connected]} connected`);
      void invalidate();
      broadcastConnected(connected);
    } else if (connectError !== undefined) {
      toast.error(connectError);
    }
    void navigate({
      search: (previous) => (previous.repo === undefined ? {} : { repo: previous.repo }),
      replace: true,
    });
  }, [connected, connectError, invalidate, navigate]);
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
              labelAction={
                <form.AppField name="variants">
                  {(variants) => (
                    <variants.ModelVariantField
                      provider={provider}
                      model={field.state.value}
                      tier="review"
                    />
                  )}
                </form.AppField>
              }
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
              labelAction={
                <form.Subscribe selector={(state) => state.values.reviewModel}>
                  {(reviewModel) => (
                    <form.AppField name="variants">
                      {(variants) => (
                        <variants.ModelVariantField
                          provider={provider}
                          model={field.state.value === "" ? reviewModel : field.state.value}
                          tier="fast"
                        />
                      )}
                    </form.AppField>
                  )}
                </form.Subscribe>
              }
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

/** Starts a connect flow for the credential described by the form. */
function useStartConnect(provider: ConnectProviderId, repoId: number | undefined) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  return (value: typeof ConnectForm.Type) =>
    api.startConnect(installationId, {
      provider,
      label: value.label,
      reviewModel: value.reviewModel,
      makeDefault: value.makeDefault,
      ...(repoId === undefined ? {} : { repoId }),
      ...(value.fastModel === "" ? {} : { fastModel: value.fastModel }),
      variants: variantsToSave(provider, value.reviewModel, value.fastModel, value.variants),
    });
}

/** Pure: whether pasted text looks like the ChatGPT redirect (so it can submit itself). */
const looksLikeChatGptRedirect = (text: string): boolean =>
  /[?&]code=/.test(text) && /[?&]state=/.test(text);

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
  const startConnect = useStartConnect("chatgpt", repoId);
  const [started, setStarted] = useState<ConnectStartView | null>(null);
  const [redirectUrl, setRedirectUrl] = useState("");
  const [completing, setCompleting] = useState(false);
  const pendingTab = useRef<Window | null>(null);

  useConnectedElsewhere((provider) => {
    if (provider === "chatgpt") {
      toast.success("ChatGPT plan connected");
      onClose();
    }
  });

  const form = useConnectForm("chatgpt", async (value) => {
    const tab = pendingTab.current;
    pendingTab.current = null;
    try {
      const next = await startConnect(value);
      setStarted(next);
      if (tab === null) {
        window.location.assign(next.authorizeUrl);
      } else {
        tab.opener = null;
        tab.location.href = next.authorizeUrl;
      }
    } catch (error) {
      tab?.close();
      toast.error(errorMessage(error, "Could not start ChatGPT sign-in"));
    }
  });

  const complete = async (url: string) => {
    if (started === null || url.trim() === "" || completing) {
      return;
    }
    setCompleting(true);
    try {
      await api.completeConnect(installationId, {
        provider: "chatgpt",
        session: started.session,
        redirectUrl: url.trim(),
      });
      await invalidate();
      toast.success("ChatGPT plan connected");
      onClose();
    } catch (error) {
      toast.error(errorMessage(error, "Could not connect ChatGPT"));
    } finally {
      setCompleting(false);
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setRedirectUrl(text);
      if (looksLikeChatGptRedirect(text)) {
        await complete(text);
      }
    } catch {
      toast.error("Clipboard access was blocked. Paste the URL into the field instead.");
    }
  };

  const pasteStep = (
    <div className="flex flex-col gap-2">
      <label htmlFor="chatgpt-redirect" className="text-sm font-medium">
        Redirected URL
      </label>
      <div className="flex gap-2">
        <input
          id="chatgpt-redirect"
          className="flex h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 font-mono text-xs shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          placeholder="http://127.0.0.1:1455/auth/callback?code=…"
          value={redirectUrl}
          onChange={(event) => setRedirectUrl(event.target.value)}
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (looksLikeChatGptRedirect(text)) {
              event.preventDefault();
              setRedirectUrl(text);
              void complete(text);
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Paste from clipboard"
          onClick={() => void pasteFromClipboard()}
        >
          <ClipboardPaste />
        </Button>
      </div>
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <OpenAIIcon className="size-4" />
            Connect ChatGPT plan {repoName === undefined ? "(All repositories)" : `(${repoName})`}
          </DialogTitle>
          <DialogDescription>
            Reviews use your ChatGPT Plus or Pro plan allowance through OpenAI&apos;s official
            &ldquo;Sign in with ChatGPT&rdquo; plan usage. You can cap this app&apos;s weekly share
            in ChatGPT Settings → Usage.
          </DialogDescription>
        </DialogHeader>
        {started === null ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              // Open the tab inside the submit gesture so popup blockers allow it.
              pendingTab.current = window.open("about:blank", "_blank");
              void form.handleSubmit().finally(() => {
                pendingTab.current?.close();
                pendingTab.current = null;
              });
            }}
          >
            <FieldGroup>
              <ConnectModelFields form={form} provider="chatgpt" />
            </FieldGroup>
            <DialogFooter className="mt-6">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <form.AppForm>
                <form.SubmitButton label="Sign in with ChatGPT" pendingLabel="Opening…" />
              </form.AppForm>
            </DialogFooter>
          </form>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void complete(redirectUrl);
            }}
          >
            <FieldGroup>
              {started.returnsToApp ? (
                <p className="text-sm text-muted-foreground">
                  Approve access in the new tab. You&apos;ll land back on cucabot and this dialog
                  closes by itself.
                </p>
              ) : (
                <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm text-muted-foreground">
                  <li>Approve access in the new tab.</li>
                  <li>
                    ChatGPT then sends your browser to{" "}
                    <code className="font-mono text-xs">127.0.0.1:1455</code>, which shows an error
                    page because cucabot runs on another machine. That is expected.
                  </li>
                  <li>Copy that page&apos;s address and paste it here. It connects right away.</li>
                </ol>
              )}
              {started.returnsToApp ? (
                <p className="text-sm text-muted-foreground">
                  Landed on an error page instead? Paste its address here.
                </p>
              ) : null}
              {pasteStep}
            </FieldGroup>
            <DialogFooter className="mt-6">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setStarted(null);
                  setRedirectUrl("");
                }}
              >
                Start over
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => window.open(started.authorizeUrl, "_blank", "noopener")}
              >
                <ExternalLink />
                Open sign-in again
              </Button>
              <Button type="submit" disabled={completing || redirectUrl.trim() === ""}>
                {completing ? "Connecting…" : "Connect"}
              </Button>
            </DialogFooter>
          </form>
        )}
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
  const startConnect = useStartConnect("openrouter", repoId);
  const form = useConnectForm("openrouter", async (value) => {
    try {
      const started = await startConnect(value);
      window.location.assign(started.authorizeUrl);
    } catch (error) {
      toast.error(errorMessage(error, "Could not start OpenRouter sign-in"));
    }
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <OpenRouterIcon className="size-4" />
            Connect OpenRouter {repoName === undefined ? "(All repositories)" : `(${repoName})`}
          </DialogTitle>
          <DialogDescription>
            Sign in to OpenRouter and approve cucabot; you come straight back here. OpenRouter
            issues an API key billed to your OpenRouter account. It is encrypted at rest and never
            shown again.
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

function ConfirmDisconnect({
  open,
  title,
  description,
  pending,
  onConfirm,
  onCancel,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly pending: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {pending ? "Disconnecting…" : "Disconnect"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ConnectedBadge({ children = "Connected" }: { readonly children?: ReactNode }) {
  return (
    <Badge variant="outline" className="border-transparent bg-success/15 text-success">
      {children}
    </Badge>
  );
}

function ConnectCard({
  provider,
  title,
  description,
  icon,
  isAdmin,
  connected,
  inherited,
  repoId,
  onConnect,
}: {
  readonly provider: ConnectProviderId;
  readonly title: string;
  readonly description: string;
  readonly icon: ReactNode;
  readonly isAdmin: boolean;
  /** Credentials this provider's connect flow created in the current scope. */
  readonly connected: number;
  /** Org credentials visible from a repository scope. */
  readonly inherited: number;
  readonly repoId: number | undefined;
  readonly onConnect: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidateModels();
  const [confirming, setConfirming] = useState(false);
  const disconnect = useMutation({
    mutationFn: () =>
      api.disconnectProvider(installationId, {
        provider,
        ...(repoId === undefined ? {} : { repoId }),
      }),
    onSuccess: async () => {
      await invalidate();
      toast.success(`${title} disconnected`);
      setConfirming(false);
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-3 space-y-0">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          {icon}
        </div>
        <div className="flex-1">
          <CardTitle className="flex items-center gap-2 text-sm">
            {title}
            {connected > 0 ? (
              <ConnectedBadge />
            ) : inherited > 0 ? (
              <ConnectedBadge>Inherited from org</ConnectedBadge>
            ) : null}
          </CardTitle>
          <CardDescription className="text-xs">{description}</CardDescription>
        </div>
        <div className="flex items-center gap-2">
          {connected > 0 ? (
            <AdminButton
              isAdmin={isAdmin}
              size="sm"
              variant="ghost"
              onClick={() => setConfirming(true)}
            >
              <Unplug />
              Disconnect
            </AdminButton>
          ) : null}
          <AdminButton isAdmin={isAdmin} size="sm" variant="outline" onClick={onConnect}>
            {connected > 0 ? "Add another" : "Connect"}
          </AdminButton>
        </div>
      </CardHeader>
      <ConfirmDisconnect
        open={confirming}
        title={`Disconnect ${title}?`}
        description={
          provider === "chatgpt"
            ? `Removes ${connected === 1 ? "the ChatGPT credential" : `all ${connected} ChatGPT credentials`} in this scope and revokes cucabot's access to your ChatGPT plan.`
            : `Removes ${connected === 1 ? "the OpenRouter key" : `all ${connected} OpenRouter keys`} created by signing in, in this scope. You can also delete the key in your OpenRouter settings.`
        }
        pending={disconnect.isPending}
        onConfirm={() => disconnect.mutate()}
        onCancel={() => setConfirming(false)}
      />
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
  const { authClient, api } = Route.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const invalidate = useInvalidateModels();
  const [connecting, setConnecting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const connect = async () => {
    setConnecting(true);
    try {
      await linkAccount(authClient, provider, window.location.pathname + window.location.search);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not connect account");
      setConnecting(false);
    }
  };
  const disconnect = useMutation({
    mutationFn: () => api.unlinkAccount(provider),
    onSuccess: async () => {
      // `me` has no observer (the layout loader reads it), so refetch it explicitly.
      await queryClient.invalidateQueries({ queryKey: queryKeys.me, refetchType: "all" });
      await Promise.all([invalidate(), router.invalidate()]);
      toast.success(`${provider === "github" ? "GitHub" : "Google"} account disconnected`);
      setConfirming(false);
    },
    onError: (error) => toast.error(error.message),
  });
  const accountName = provider === "github" ? "GitHub" : "Google";
  return (
    <Card>
      <CardHeader className="flex flex-row items-center gap-3 space-y-0">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          {icon}
        </div>
        <div className="flex-1">
          <CardTitle className="flex items-center gap-2 text-sm">
            {title}
            {connected ? <ConnectedBadge /> : null}
          </CardTitle>
          <CardDescription className="text-xs">{description}</CardDescription>
        </div>
        <div className="flex items-center gap-2">
          {connected ? (
            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
              <Unplug />
              Disconnect
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={connecting} onClick={() => void connect()}>
            {connected ? "Reconnect" : "Connect"}
          </Button>
        </div>
      </CardHeader>
      <ConfirmDisconnect
        open={confirming}
        title={`Disconnect your ${accountName} account?`}
        description={
          provider === "github"
            ? "Model credentials that use your GitHub account are removed in every organization. cucabot also needs GitHub to list your installations, so sign in with GitHub again to sync them later."
            : "Model credentials that use your Google account (Vertex AI) are removed in every organization."
        }
        pending={disconnect.isPending}
        onConfirm={() => disconnect.mutate()}
        onCancel={() => setConfirming(false)}
      />
    </Card>
  );
}

const EditCredentialForm = Schema.Struct({
  label: Schema.NonEmptyString,
  reviewModel: Schema.NonEmptyString,
  fastModel: Schema.String,
  variants: ModelVariants,
});
const EditCredentialSchema = Schema.toStandardSchemaV1(EditCredentialForm);

function EditCredentialDialog({
  credential,
  onClose,
}: {
  readonly credential: CredentialView;
  readonly onClose: () => void;
}) {
  const { installationId } = Route.useParams();
  const { api } = Route.useRouteContext();
  const invalidate = useInvalidateModels();
  const form = useAppForm({
    defaultValues: {
      label: credential.label,
      reviewModel: credential.reviewModel,
      fastModel: credential.fastModel ?? "",
      variants: credential.variants,
    } satisfies typeof EditCredentialForm.Encoded,
    validators: { onChange: EditCredentialSchema },
    onSubmit: async ({ value }) => {
      try {
        await api.updateCredential(installationId, credential.id, {
          label: value.label,
          reviewModel: value.reviewModel,
          fastModel: value.fastModel === "" ? null : value.fastModel,
          variants: variantsToSave(
            credential.provider,
            value.reviewModel,
            value.fastModel,
            value.variants,
          ),
        });
        await invalidate();
        toast.success(`${value.label} updated`);
        onClose();
      } catch (error) {
        toast.error(errorMessage(error, "Could not update credential"));
      }
    },
  });

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ProviderIcon provider={credential.provider} className="size-4" />
            Edit {credential.label}
          </DialogTitle>
          <DialogDescription>
            Change the models and model options (effort, fast mode) this{" "}
            {PROVIDER_LABELS[credential.provider]} credential uses. The stored key or connection
            stays as it is.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <FieldGroup>
            <form.AppField name="label">
              {(field) => <field.TextField label="Label" />}
            </form.AppField>
            <div className="grid gap-4 sm:grid-cols-2">
              <form.AppField name="reviewModel">
                {(field) => (
                  <field.ModelComboboxField
                    labelAction={
                      <form.AppField name="variants">
                        {(variants) => (
                          <variants.ModelVariantField
                            provider={credential.provider}
                            model={field.state.value}
                            tier="review"
                          />
                        )}
                      </form.AppField>
                    }
                    label="Review model"
                    description="Reviews, Q&A, and fixes."
                    provider={credential.provider}
                    tier="review"
                  />
                )}
              </form.AppField>
              <form.AppField name="fastModel">
                {(field) => (
                  <field.ModelComboboxField
                    labelAction={
                      <form.Subscribe selector={(state) => state.values.reviewModel}>
                        {(reviewModel) => (
                          <form.AppField name="variants">
                            {(variants) => (
                              <variants.ModelVariantField
                                provider={credential.provider}
                                model={field.state.value === "" ? reviewModel : field.state.value}
                                tier="fast"
                              />
                            )}
                          </form.AppField>
                        )}
                      </form.Subscribe>
                    }
                    label="Fast model"
                    description="Summaries and notes (optional)."
                    provider={credential.provider}
                    tier="fast"
                    allowEmpty
                  />
                )}
              </form.AppField>
            </div>
          </FieldGroup>
          <DialogFooter className="mt-6">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <form.AppForm>
              <form.SubmitButton label="Save changes" pendingLabel="Saving…" />
            </form.AppForm>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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
  onEdit: (credential: CredentialView) => void,
  onRemove: (credential: CredentialView) => void,
) =>
  helper.columns([
    helper.accessor("label", {
      header: "Credential",
      cell: ({ row }) => {
        const inherited = repo !== undefined && row.original.repoId === null;
        return (
          <div className="flex items-center gap-3">
            <ProviderIcon provider={row.original.provider} className="size-4 shrink-0" />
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
          </div>
        );
      },
    }),
    helper.accessor("reviewModel", {
      header: "Review model",
      cell: ({ getValue, row }) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-xs">{getValue()}</span>
          <ModelVariantSummary
            provider={row.original.provider}
            model={getValue()}
            variant={row.original.variants.review}
          />
        </div>
      ),
    }),
    helper.accessor((credential) => credential.fastModel ?? "", {
      id: "fastModel",
      header: "Fast model",
      cell: ({ getValue, row }) => (
        <div className="flex flex-col gap-0.5">
          <span className="font-mono text-xs text-muted-foreground">{getValue() || "—"}</span>
          <ModelVariantSummary
            provider={row.original.provider}
            model={getValue() || row.original.reviewModel}
            variant={row.original.variants.fast}
          />
        </div>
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
                <DropdownMenuItem onSelect={() => onEdit(row.original)}>
                  <Pencil />
                  Edit models
                </DropdownMenuItem>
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
  useConnectOutcome();
  useConnectedElsewhere(() => void invalidate());
  const scopeRepoId = activeRepo?.id ?? null;
  const connectCounts = (provider: ConnectProviderId) => {
    const created = credentials.filter(
      (credential) =>
        credential.provider === provider &&
        (provider === "chatgpt" || credential.options["connectedVia"] === "oauth"),
    );
    return {
      connected: created.filter((credential) => credential.repoId === scopeRepoId).length,
      inherited: created.filter((credential) => scopeRepoId !== null && credential.repoId === null)
        .length,
    };
  };
  const [removing, setRemoving] = useState<CredentialView | null>(null);
  const [editing, setEditing] = useState<CredentialView | null>(null);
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
    () => credentialColumns(isAdmin, repo, (id) => makeDefault.mutate(id), setEditing, setRemoving),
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
          icon={<GoogleCloudIcon className="size-5" />}
          connected={linked.has("google")}
        />
        <ConnectCard
          provider="chatgpt"
          title="ChatGPT plan"
          description="Review with OpenAI models on your ChatGPT Plus or Pro plan."
          icon={<OpenAIIcon className="size-5" />}
          isAdmin={isAdmin}
          repoId={activeRepo?.id}
          {...connectCounts("chatgpt")}
          onConnect={() => setDialog("chatgpt")}
        />
        <ConnectCard
          provider="openrouter"
          title="OpenRouter"
          description="Sign in to OpenRouter instead of pasting an API key."
          icon={<OpenRouterIcon className="size-5" />}
          isAdmin={isAdmin}
          repoId={activeRepo?.id}
          {...connectCounts("openrouter")}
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
      {editing === null ? null : (
        <EditCredentialDialog
          key={editing.id}
          credential={editing}
          onClose={() => setEditing(null)}
        />
      )}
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
