import type { AgentRunKind } from "@cucabot/contract";
import { queryOptions } from "@tanstack/react-query";
import type { Api } from "./api.ts";

const scopeKey = (repoId?: number) => repoId ?? "all";

/** Hierarchical query keys: invalidating a prefix refreshes everything below it. */
export const queryKeys = {
  me: ["me"] as const,
  cliTokens: ["cli-tokens"] as const,
  installations: ["installations"] as const,
  installation: (id: number) => ["installations", id] as const,
  repositories: (id: number) => ["installations", id, "repositories"] as const,
  settings: (id: number, repoId?: number) =>
    ["installations", id, "settings", scopeKey(repoId)] as const,
  settingsAll: (id: number) => ["installations", id, "settings"] as const,
  credentials: (id: number, repoId?: number) =>
    ["installations", id, "credentials", scopeKey(repoId)] as const,
  credentialsAll: (id: number) => ["installations", id, "credentials"] as const,
  memories: (id: number, repoId?: number) =>
    ["installations", id, "memories", scopeKey(repoId)] as const,
  memoriesAll: (id: number) => ["installations", id, "memories"] as const,
  guidelines: (id: number, repoId?: number) =>
    ["installations", id, "guidelines", scopeKey(repoId)] as const,
  guidelinesAll: (id: number) => ["installations", id, "guidelines"] as const,
  sharedRules: (id: number) => ["installations", id, "shared-rules"] as const,
  members: (id: number) => ["installations", id, "members"] as const,
  insights: (id: number, days: number, repoId?: number) =>
    ["installations", id, "insights", days, scopeKey(repoId)] as const,
  impact: (id: number, days: number, repoId?: number) =>
    ["installations", id, "impact", days, scopeKey(repoId)] as const,
  runs: (id: number, kind: AgentRunKind | undefined, repoId?: number) =>
    ["installations", id, "runs", kind ?? "all", scopeKey(repoId)] as const,
  runsAll: (id: number) => ["installations", id, "runs"] as const,
  reviewDetail: (id: number, reviewId: string) =>
    ["installations", id, "reviews", reviewId] as const,
  codeGraph: (id: number, repoId: number, query = "") =>
    ["installations", id, "repositories", repoId, "graph", query] as const,
  billing: (id: number) => ["installations", id, "billing"] as const,
  auditLog: (id: number) => ["installations", id, "audit-log"] as const,
  webhookDeliveries: (id: number) => ["installations", id, "webhook-deliveries"] as const,
  spend: (id: number) => ["installations", id, "spend"] as const,
  adminInstallations: ["admin", "installations"] as const,
  adminMetrics: ["admin", "metrics"] as const,
};

const MINUTE = 60_000;

/** Query option factories bound to an API client. */
export const createQueries = (api: Api) => ({
  me: () => queryOptions({ queryKey: queryKeys.me, queryFn: api.me, staleTime: 5 * MINUTE }),
  cliTokens: () => queryOptions({ queryKey: queryKeys.cliTokens, queryFn: api.cliTokens }),
  installations: () =>
    queryOptions({ queryKey: queryKeys.installations, queryFn: api.installations }),
  repositories: (id: number) =>
    queryOptions({ queryKey: queryKeys.repositories(id), queryFn: () => api.repositories(id) }),
  settings: (id: number, repoId?: number) =>
    queryOptions({
      queryKey: queryKeys.settings(id, repoId),
      queryFn: () => api.settings(id, repoId),
    }),
  credentials: (id: number, repoId?: number) =>
    queryOptions({
      queryKey: queryKeys.credentials(id, repoId),
      queryFn: () => api.credentials(id, repoId),
    }),
  memories: (id: number, repoId?: number) =>
    queryOptions({
      queryKey: queryKeys.memories(id, repoId),
      queryFn: () => api.memories(id, repoId),
    }),
  guidelines: (id: number, repoId?: number) =>
    queryOptions({
      queryKey: queryKeys.guidelines(id, repoId),
      queryFn: () => api.guidelines(id, repoId),
    }),
  sharedRules: (id: number) =>
    queryOptions({ queryKey: queryKeys.sharedRules(id), queryFn: () => api.sharedRules(id) }),
  members: (id: number) =>
    queryOptions({ queryKey: queryKeys.members(id), queryFn: () => api.members(id) }),
  webhookDeliveries: (id: number) =>
    queryOptions({
      queryKey: queryKeys.webhookDeliveries(id),
      queryFn: () => api.webhookDeliveries(id),
      staleTime: MINUTE,
    }),
  spend: (id: number) =>
    queryOptions({
      queryKey: queryKeys.spend(id),
      queryFn: () => api.spend(id),
      staleTime: MINUTE,
    }),
  insights: (id: number, days: number, repoId?: number) =>
    queryOptions({
      queryKey: queryKeys.insights(id, days, repoId),
      queryFn: () => api.insights(id, days, repoId),
      staleTime: MINUTE,
    }),
  impact: (id: number, days: number, repoId?: number) =>
    queryOptions({
      queryKey: queryKeys.impact(id, days, repoId),
      queryFn: () => api.impact(id, days, repoId),
      staleTime: MINUTE,
    }),
  runs: (id: number, kind: AgentRunKind | undefined, repoId?: number) =>
    queryOptions({
      queryKey: queryKeys.runs(id, kind, repoId),
      queryFn: () => api.runs(id, kind, 200, repoId),
      refetchInterval: (query) =>
        query.state.data?.some((run) => run.status === "running") ? 5_000 : 30_000,
    }),
  reviewDetail: (id: number, reviewId: string) =>
    queryOptions({
      queryKey: queryKeys.reviewDetail(id, reviewId),
      queryFn: () => api.reviewDetail(id, reviewId),
    }),
  codeGraph: (id: number, repoId: number, query = "") =>
    queryOptions({
      queryKey: queryKeys.codeGraph(id, repoId, query),
      queryFn: () => api.codeGraph(id, repoId, query),
      staleTime: MINUTE,
    }),
  billing: (id: number) =>
    queryOptions({
      queryKey: queryKeys.billing(id),
      queryFn: () => api.billing(id),
      staleTime: MINUTE,
    }),
  adminMetrics: () =>
    queryOptions({
      queryKey: queryKeys.adminMetrics,
      queryFn: api.adminMetrics,
      staleTime: MINUTE,
    }),
  adminInstallations: () =>
    queryOptions({
      queryKey: queryKeys.adminInstallations,
      queryFn: api.adminInstallations,
    }),
});

export type Queries = ReturnType<typeof createQueries>;
