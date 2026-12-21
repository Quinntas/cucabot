import {
  AccountCredentialInput,
  ConnectCompleteInput,
  ConnectDisconnectInput,
  ConnectStartInput,
  ConnectStartView,
  CredentialPatch,
  Disconnected,
  AddMemberInput,
  AdminInstallationBillingView,
  AdminMetricsView,
  ApiError as ApiErrorBody,
  type AgentRunKind,
  ApiKeyCredentialInput,
  BusinessCheckoutView,
  CheckoutUrlResponse,
  CliAskInput,
  CliAskResponse,
  CliComplianceInput,
  CliComplianceResponse,
  CliGraphImpactInput,
  CliGraphImpactResponse,
  CliPrActionInput,
  CliPrActionResponse,
  CliPrPromptInput,
  CliPrPromptResponse,
  CliResolvedRepoView,
  CliResolveRepoInput,
  CliReviewInput,
  CliReviewResponse,
  CliSummaryInput,
  CliSummaryResponse,
  CliTokenView,
  CodeGraphView,
  CopyBulkInput,
  CopyCountResult,
  CopyTargetInput,
  CreateBusinessCheckoutInput,
  CreateCheckoutInput,
  Created,
  CreatedCliTokenView,
  CreateCliTokenInput,
  CreateGuidelineInput,
  CreateMemoryInput,
  CredentialView,
  GuidelineView,
  InstallationBillingView,
  InstallationSettings,
  InstallationSummary,
  Me,
  MembersResponse,
  MemoryPatch,
  MemoryView,
  ImpactView,
  OverviewView,
  PlanErrorPayload,
  ReconcileCheckoutInput,
  ReindexResult,
  RepositoryView,
  RerunReviewInput,
  RerunReviewResult,
  DryRunReviewInput,
  DryRunReviewResult,
  AuditLogPage,
  WebhookDeliveryView,
  RedeliverResult,
  SpendStatusView,
  ReviewDetailView,
  RunView,
  ScopedSettingsView,
  type SecretName,
  SetPlanOverrideInput,
  SetRepositoryEnabledInput,
  SharedRuleModeInput,
  SharedRuleView,
  SyncResult,
  TestGuidelineInput,
  TestGuidelineResponse,
  UpdateFindingStatusInput,
  UpdateGuidelineInput,
  UpdateMemberRoleInput,
} from "@cucabot/contract";
import { Option, Schema } from "effect";

/** A failed API call with the HTTP status and the server's message. */
export class ApiError extends Error {
  readonly status: number;
  readonly planError: PlanErrorPayload | undefined;

  constructor(status: number, message: string, planError?: PlanErrorPayload) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.planError = planError;
  }
}

export const isUnauthorized = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 401;

export const isPlanError = (
  error: unknown,
): error is ApiError & { readonly planError: PlanErrorPayload } =>
  error instanceof ApiError && error.status === 402 && error.planError !== undefined;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface RequestOptions {
  readonly method?: Method;
  readonly body?: unknown;
  readonly query?: Readonly<Record<string, string | number | undefined>>;
}

const decodeError = Schema.decodeUnknownOption(ApiErrorBody);
const decodePlanError = Schema.decodeUnknownOption(PlanErrorPayload);
const Acknowledged = Schema.Record(Schema.String, Schema.Unknown);

const queryString = (query: RequestOptions["query"]): string => {
  const entries = Object.entries(query ?? {}).flatMap(([key, value]): Array<[string, string]> =>
    value === undefined ? [] : [[key, String(value)]],
  );
  return entries.length === 0 ? "" : `?${new URLSearchParams(entries).toString()}`;
};

/** The subset of `fetch` the client needs (easy to fake in tests). */
export type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const installation = (id: number) => `/api/installations/${id}`;

const encode = <A, I>(schema: Schema.Codec<A, I>, value: A) => Schema.encodeSync(schema)(value);

/**
 * Typed client for the cucabot REST API. Every response is decoded with the
 * shared contract schemas, so drift between server and client fails loudly.
 */
export const createApi = (
  baseUrl = "",
  fetcher: Fetcher = (input, init) => fetch(input, init),
  bearerToken?: string,
) => {
  const request = async <A, I>(
    schema: Schema.Codec<A, I>,
    path: string,
    options: RequestOptions = {},
  ): Promise<A> => {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (bearerToken !== undefined) {
      headers["authorization"] = `Bearer ${bearerToken}`;
    }
    const response = await fetcher(`${baseUrl}${path}${queryString(options.query)}`, {
      method: options.method ?? "GET",
      credentials: "include",
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const planError = Option.getOrUndefined(decodePlanError(payload));
      const message =
        planError?.error ??
        Option.match(decodeError(payload), {
          onNone: () => `Request failed (${response.status})`,
          onSome: (body) => body.error,
        });
      throw new ApiError(response.status, message, planError);
    }
    return Schema.decodeUnknownPromise(schema)(payload);
  };

  return {
    me: () => request(Me, "/api/me"),
    syncInstallations: () => request(SyncResult, "/api/installations/sync", { method: "POST" }),
    installations: () => request(Schema.Array(InstallationSummary), "/api/installations"),

    repositories: (id: number) =>
      request(Schema.Array(RepositoryView), `${installation(id)}/repositories`),
    setRepositoryEnabled: (id: number, repoId: number, enabled: boolean) =>
      request(Acknowledged, `${installation(id)}/repositories/${repoId}`, {
        method: "PATCH",
        body: encode(SetRepositoryEnabledInput, { enabled }),
      }),
    auditLog: (id: number, before?: string) =>
      request(AuditLogPage, `${installation(id)}/audit-log`, { query: { before } }),
    webhookDeliveries: (id: number) =>
      request(Schema.Array(WebhookDeliveryView), `${installation(id)}/webhook-deliveries`),
    redeliverWebhook: (id: number, deliveryId: number) =>
      request(RedeliverResult, `${installation(id)}/webhook-deliveries/${deliveryId}/redeliver`, {
        method: "POST",
      }),
    spend: (id: number) => request(SpendStatusView, `${installation(id)}/spend`),
    dryRunReview: (id: number, repoId: number, number: number) =>
      request(DryRunReviewResult, `${installation(id)}/repositories/${repoId}/dry-run`, {
        method: "POST",
        body: encode(DryRunReviewInput, { number }),
      }),
    reindex: (id: number, repoId: number) =>
      request(ReindexResult, `${installation(id)}/repositories/${repoId}/reindex`, {
        method: "POST",
      }),
    codeGraph: (id: number, repoId: number, q?: string, limit?: number) =>
      request(CodeGraphView, `${installation(id)}/repositories/${repoId}/graph`, {
        query: { q: q === "" ? undefined : q, limit },
      }),

    settings: (id: number, repoId?: number) =>
      request(ScopedSettingsView, `${installation(id)}/settings`, { query: { repoId } }),
    updateSettings: (id: number, settings: InstallationSettings, repoId?: number) =>
      request(ScopedSettingsView, `${installation(id)}/settings`, {
        method: "PUT",
        query: { repoId },
        body: encode(InstallationSettings, settings),
      }),
    putSecret: (id: number, name: SecretName, value: string, repoId?: number) =>
      request(Acknowledged, `${installation(id)}/secrets/${name}`, {
        method: "PUT",
        query: { repoId },
        body: { value },
      }),
    deleteSecret: (id: number, name: SecretName, repoId?: number) =>
      request(Acknowledged, `${installation(id)}/secrets/${name}`, {
        method: "DELETE",
        query: { repoId },
      }),

    credentials: (id: number, repoId?: number) =>
      request(Schema.Array(CredentialView), `${installation(id)}/credentials`, {
        query: { repoId },
      }),
    addApiKeyCredential: (id: number, input: ApiKeyCredentialInput) =>
      request(Created, `${installation(id)}/credentials/api-key`, {
        method: "POST",
        body: encode(ApiKeyCredentialInput, input),
      }),
    addAccountCredential: (id: number, input: AccountCredentialInput) =>
      request(Created, `${installation(id)}/credentials/account`, {
        method: "POST",
        body: encode(AccountCredentialInput, input),
      }),
    startConnect: (id: number, input: ConnectStartInput) =>
      request(ConnectStartView, `${installation(id)}/credentials/connect/start`, {
        method: "POST",
        body: encode(ConnectStartInput, input),
      }),
    completeConnect: (id: number, input: ConnectCompleteInput) =>
      request(Created, `${installation(id)}/credentials/connect/complete`, {
        method: "POST",
        body: encode(ConnectCompleteInput, input),
      }),
    disconnectProvider: (id: number, input: ConnectDisconnectInput) =>
      request(Disconnected, `${installation(id)}/credentials/disconnect`, {
        method: "POST",
        body: encode(ConnectDisconnectInput, input),
      }),
    unlinkAccount: (provider: "github" | "google") =>
      request(Acknowledged, `/api/me/accounts/${provider}`, { method: "DELETE" }),
    setDefaultCredential: (id: number, credentialId: string) =>
      request(Acknowledged, `${installation(id)}/credentials/${credentialId}/default`, {
        method: "POST",
      }),
    updateCredential: (id: number, credentialId: string, patch: CredentialPatch) =>
      request(Acknowledged, `${installation(id)}/credentials/${credentialId}`, {
        method: "PATCH",
        body: encode(CredentialPatch, patch),
      }),
    removeCredential: (id: number, credentialId: string) =>
      request(Acknowledged, `${installation(id)}/credentials/${credentialId}`, {
        method: "DELETE",
      }),

    memories: (id: number, repoId?: number) =>
      request(Schema.Array(MemoryView), `${installation(id)}/memories`, { query: { repoId } }),
    createMemory: (id: number, input: CreateMemoryInput) =>
      request(Created, `${installation(id)}/memories`, {
        method: "POST",
        body: encode(CreateMemoryInput, input),
      }),
    updateMemory: (id: number, memoryId: string, patch: MemoryPatch) =>
      request(Acknowledged, `${installation(id)}/memories/${memoryId}`, {
        method: "PATCH",
        body: encode(MemoryPatch, patch),
      }),
    copyMemory: (id: number, memoryId: string, targetRepoId: number | null) =>
      request(Created, `${installation(id)}/memories/${memoryId}/copy`, {
        method: "POST",
        body: encode(CopyTargetInput, { targetRepoId }),
      }),
    copyAllMemories: (id: number, sourceRepoId: number | null, targetRepoId: number | null) =>
      request(CopyCountResult, `${installation(id)}/memories/copy-all`, {
        method: "POST",
        body: encode(CopyBulkInput, { sourceRepoId, targetRepoId }),
      }),

    guidelines: (id: number, repoId?: number) =>
      request(Schema.Array(GuidelineView), `${installation(id)}/guidelines`, {
        query: { repoId },
      }),
    createGuideline: (id: number, input: CreateGuidelineInput) =>
      request(Created, `${installation(id)}/guidelines`, {
        method: "POST",
        body: encode(CreateGuidelineInput, input),
      }),
    updateGuideline: (id: number, guidelineId: string, patch: UpdateGuidelineInput) =>
      request(Acknowledged, `${installation(id)}/guidelines/${guidelineId}`, {
        method: "PATCH",
        body: encode(UpdateGuidelineInput, patch),
      }),
    deleteGuideline: (id: number, guidelineId: string) =>
      request(Acknowledged, `${installation(id)}/guidelines/${guidelineId}`, {
        method: "DELETE",
      }),
    copyGuideline: (id: number, guidelineId: string, targetRepoId: number | null) =>
      request(Created, `${installation(id)}/guidelines/${guidelineId}/copy`, {
        method: "POST",
        body: encode(CopyTargetInput, { targetRepoId }),
      }),
    copyAllGuidelines: (id: number, sourceRepoId: number | null, targetRepoId: number | null) =>
      request(CopyCountResult, `${installation(id)}/guidelines/copy-all`, {
        method: "POST",
        body: encode(CopyBulkInput, { sourceRepoId, targetRepoId }),
      }),
    testGuideline: (id: number, input: TestGuidelineInput) =>
      request(TestGuidelineResponse, `${installation(id)}/guidelines/test`, {
        method: "POST",
        body: encode(TestGuidelineInput, input),
      }),

    sharedRules: (id: number) =>
      request(Schema.Array(SharedRuleView), `${installation(id)}/shared-rules`),
    remapSharedRules: (id: number) =>
      request(Acknowledged, `${installation(id)}/shared-rules/remap`, { method: "POST" }),
    setSharedRuleMode: (id: number, input: SharedRuleModeInput) =>
      request(Acknowledged, `${installation(id)}/shared-rules`, {
        method: "PATCH",
        body: encode(SharedRuleModeInput, input),
      }),
    disableSharedRules: (id: number) =>
      request(Acknowledged, `${installation(id)}/shared-rules`, { method: "DELETE" }),

    members: (id: number) => request(MembersResponse, `${installation(id)}/members`),
    addMember: (id: number, input: AddMemberInput) =>
      request(Acknowledged, `${installation(id)}/members`, {
        method: "POST",
        body: encode(AddMemberInput, input),
      }),
    updateMemberRole: (id: number, userId: string, input: UpdateMemberRoleInput) =>
      request(Acknowledged, `${installation(id)}/members/${userId}`, {
        method: "PATCH",
        body: encode(UpdateMemberRoleInput, input),
      }),
    removeMember: (id: number, userId: string) =>
      request(Acknowledged, `${installation(id)}/members/${userId}`, { method: "DELETE" }),
    deleteInvite: (id: number, inviteId: string) =>
      request(Acknowledged, `${installation(id)}/invites/${inviteId}`, { method: "DELETE" }),

    insights: (id: number, days: number, repoId?: number) =>
      request(OverviewView, `${installation(id)}/insights`, { query: { days, repoId } }),
    impact: (id: number, days: number, repoId?: number) =>
      request(ImpactView, `${installation(id)}/impact`, { query: { days, repoId } }),
    runs: (id: number, kind: AgentRunKind | undefined, limit: number, repoId?: number) =>
      request(Schema.Array(RunView), `${installation(id)}/runs`, {
        query: { kind, limit, repoId },
      }),
    reviewDetail: (id: number, reviewId: string) =>
      request(ReviewDetailView, `${installation(id)}/reviews/${reviewId}`),
    updateReviewFindingStatus: (
      id: number,
      reviewId: string,
      fingerprint: string,
      status: UpdateFindingStatusInput["status"],
    ) =>
      request(
        Acknowledged,
        `${installation(id)}/reviews/${reviewId}/findings/${encodeURIComponent(fingerprint)}`,
        {
          method: "PATCH",
          body: encode(UpdateFindingStatusInput, { status }),
        },
      ),

    rerunReview: (id: number, reviewId: string, mode: RerunReviewInput["mode"]) =>
      request(RerunReviewResult, `${installation(id)}/reviews/${reviewId}/rerun`, {
        method: "POST",
        body: encode(RerunReviewInput, { mode }),
      }),

    cliTokens: () => request(Schema.Array(CliTokenView), "/api/cli/tokens"),
    createCliToken: (input: CreateCliTokenInput) =>
      request(CreatedCliTokenView, "/api/cli/tokens", {
        method: "POST",
        body: encode(CreateCliTokenInput, input),
      }),
    revokeCliToken: (tokenId: string) =>
      request(Acknowledged, `/api/cli/tokens/${tokenId}`, { method: "DELETE" }),
    cliResolveRepo: (input: CliResolveRepoInput) =>
      request(CliResolvedRepoView, "/api/cli/resolve-repo", {
        method: "POST",
        body: encode(CliResolveRepoInput, input),
      }),
    cliReview: (input: CliReviewInput) =>
      request(CliReviewResponse, "/api/cli/review", {
        method: "POST",
        body: encode(CliReviewInput, input),
      }),
    cliSummary: (input: CliSummaryInput) =>
      request(CliSummaryResponse, "/api/cli/summary", {
        method: "POST",
        body: encode(CliSummaryInput, input),
      }),
    cliCompliance: (input: CliComplianceInput) =>
      request(CliComplianceResponse, "/api/cli/compliance", {
        method: "POST",
        body: encode(CliComplianceInput, input),
      }),
    cliAsk: (input: CliAskInput) =>
      request(CliAskResponse, "/api/cli/ask", {
        method: "POST",
        body: encode(CliAskInput, input),
      }),
    cliGraphImpact: (input: CliGraphImpactInput) =>
      request(CliGraphImpactResponse, "/api/cli/graph/impact", {
        method: "POST",
        body: encode(CliGraphImpactInput, input),
      }),
    cliPrPrompt: (input: CliPrPromptInput) =>
      request(CliPrPromptResponse, "/api/cli/pr/prompt", {
        method: "POST",
        body: encode(CliPrPromptInput, input),
      }),
    cliTriggerPr: (input: CliPrActionInput) =>
      request(CliPrActionResponse, "/api/cli/pr", {
        method: "POST",
        body: encode(CliPrActionInput, input),
      }),

    billing: (id: number) => request(InstallationBillingView, `${installation(id)}/billing`),
    createCheckout: (id: number, input: CreateCheckoutInput) =>
      request(CheckoutUrlResponse, `${installation(id)}/billing/checkout`, {
        method: "POST",
        body: encode(CreateCheckoutInput, input),
      }),
    createBillingPortal: (id: number) =>
      request(CheckoutUrlResponse, `${installation(id)}/billing/portal`, {
        method: "POST",
      }),
    reconcileCheckout: (id: number, checkoutId: string) =>
      request(InstallationBillingView, `${installation(id)}/billing/reconcile`, {
        method: "POST",
        body: encode(ReconcileCheckoutInput, { checkoutId }),
      }),

    adminMetrics: () => request(AdminMetricsView, "/api/admin/metrics"),
    adminInstallations: () =>
      request(Schema.Array(AdminInstallationBillingView), "/api/admin/installations"),
    setAdminPlanOverride: (id: number, input: SetPlanOverrideInput) =>
      request(AdminInstallationBillingView, `/api/admin/installations/${id}/plan`, {
        method: "PUT",
        body: encode(SetPlanOverrideInput, input),
      }),
    createBusinessCheckout: (id: number, input: CreateBusinessCheckoutInput) =>
      request(BusinessCheckoutView, `/api/admin/installations/${id}/business-checkout`, {
        method: "POST",
        body: encode(CreateBusinessCheckoutInput, input),
      }),
    clearAdminPlanOverride: (id: number) =>
      request(AdminInstallationBillingView, `/api/admin/installations/${id}/plan`, {
        method: "DELETE",
      }),
  };
};

export type Api = ReturnType<typeof createApi>;
