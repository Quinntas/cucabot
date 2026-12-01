import type { AgentRunKind } from "@cucabot/contract";
import { queryOptions } from "@tanstack/react-query";
import type { Api } from "./api.ts";

/** Hierarchical query keys: invalidating a prefix refreshes everything below it. */
export const queryKeys = {
  me: ["me"] as const,
  installations: ["installations"] as const,
  installation: (id: number) => ["installations", id] as const,
  repositories: (id: number) => ["installations", id, "repositories"] as const,
  settings: (id: number) => ["installations", id, "settings"] as const,
  credentials: (id: number) => ["installations", id, "credentials"] as const,
  memories: (id: number) => ["installations", id, "memories"] as const,
  sharedRules: (id: number) => ["installations", id, "shared-rules"] as const,
  insights: (id: number, days: number) => ["installations", id, "insights", days] as const,
  runs: (id: number, kind: AgentRunKind | undefined) =>
    ["installations", id, "runs", kind ?? "all"] as const,
};

const MINUTE = 60_000;

/** Query option factories bound to an API client. */
export const createQueries = (api: Api) => ({
  me: () => queryOptions({ queryKey: queryKeys.me, queryFn: api.me, staleTime: 5 * MINUTE }),
  installations: () =>
    queryOptions({ queryKey: queryKeys.installations, queryFn: api.installations }),
  repositories: (id: number) =>
    queryOptions({ queryKey: queryKeys.repositories(id), queryFn: () => api.repositories(id) }),
  settings: (id: number) =>
    queryOptions({ queryKey: queryKeys.settings(id), queryFn: () => api.settings(id) }),
  credentials: (id: number) =>
    queryOptions({ queryKey: queryKeys.credentials(id), queryFn: () => api.credentials(id) }),
  memories: (id: number) =>
    queryOptions({ queryKey: queryKeys.memories(id), queryFn: () => api.memories(id) }),
  sharedRules: (id: number) =>
    queryOptions({ queryKey: queryKeys.sharedRules(id), queryFn: () => api.sharedRules(id) }),
  insights: (id: number, days: number) =>
    queryOptions({
      queryKey: queryKeys.insights(id, days),
      queryFn: () => api.insights(id, days),
      staleTime: MINUTE,
    }),
  runs: (id: number, kind: AgentRunKind | undefined) =>
    queryOptions({
      queryKey: queryKeys.runs(id, kind),
      queryFn: () => api.runs(id, kind, 200),
      refetchInterval: 30_000,
    }),
});

export type Queries = ReturnType<typeof createQueries>;
