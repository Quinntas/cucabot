import {
  AccountCredentialInput,
  ApiError as ApiErrorBody,
  type AgentRunKind,
  ApiKeyCredentialInput,
  Created,
  CredentialView,
  InstallationSettings,
  InstallationSummary,
  Me,
  MemoryPatch,
  MemoryView,
  OverviewView,
  ReindexResult,
  RepositoryView,
  RunView,
  type SecretName,
  SharedRuleModeInput,
  SharedRuleView,
  SyncResult,
} from "@cucabot/contract";
import { Option, Schema } from "effect";

/** A failed API call with the HTTP status and the server's message. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export const isUnauthorized = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 401;

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface RequestOptions {
  readonly method?: Method;
  readonly body?: unknown;
  readonly query?: Readonly<Record<string, string | number | undefined>>;
}

const decodeError = Schema.decodeUnknownOption(ApiErrorBody);
const Acknowledged = Schema.Record(Schema.String, Schema.Unknown);

const queryString = (query: RequestOptions["query"]): string => {
  const entries = Object.entries(query ?? {}).flatMap(([key, value]) =>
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
export const createApi = (baseUrl = "", fetcher: Fetcher = (input, init) => fetch(input, init)) => {
  const request = async <A, I>(
    schema: Schema.Codec<A, I>,
    path: string,
    options: RequestOptions = {},
  ): Promise<A> => {
    const response = await fetcher(`${baseUrl}${path}${queryString(options.query)}`, {
      method: options.method ?? "GET",
      credentials: "include",
      headers: options.body === undefined ? {} : { "content-type": "application/json" },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const message = Option.match(decodeError(payload), {
        onNone: () => `Request failed (${response.status})`,
        onSome: (body) => body.error,
      });
      throw new ApiError(response.status, message);
    }
    return Schema.decodeUnknownPromise(schema)(payload);
  };

  return {
    me: () => request(Me, "/api/me"),
    syncInstallations: () => request(SyncResult, "/api/installations/sync", { method: "POST" }),
    installations: () => request(Schema.Array(InstallationSummary), "/api/installations"),

    repositories: (id: number) =>
      request(Schema.Array(RepositoryView), `${installation(id)}/repositories`),
    reindex: (id: number, repoId: number) =>
      request(ReindexResult, `${installation(id)}/repositories/${repoId}/reindex`, {
        method: "POST",
      }),

    settings: (id: number) => request(InstallationSettings, `${installation(id)}/settings`),
    updateSettings: (id: number, settings: InstallationSettings) =>
      request(InstallationSettings, `${installation(id)}/settings`, {
        method: "PUT",
        body: encode(InstallationSettings, settings),
      }),
    putSecret: (id: number, name: SecretName, value: string) =>
      request(Acknowledged, `${installation(id)}/secrets/${name}`, {
        method: "PUT",
        body: { value },
      }),
    deleteSecret: (id: number, name: SecretName) =>
      request(Acknowledged, `${installation(id)}/secrets/${name}`, { method: "DELETE" }),

    credentials: (id: number) =>
      request(Schema.Array(CredentialView), `${installation(id)}/credentials`),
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
    setDefaultCredential: (id: number, credentialId: string) =>
      request(Acknowledged, `${installation(id)}/credentials/${credentialId}/default`, {
        method: "POST",
      }),
    removeCredential: (id: number, credentialId: string) =>
      request(Acknowledged, `${installation(id)}/credentials/${credentialId}`, {
        method: "DELETE",
      }),

    memories: (id: number) => request(Schema.Array(MemoryView), `${installation(id)}/memories`),
    updateMemory: (id: number, memoryId: string, patch: MemoryPatch) =>
      request(Acknowledged, `${installation(id)}/memories/${memoryId}`, {
        method: "PATCH",
        body: encode(MemoryPatch, patch),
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

    insights: (id: number, days: number) =>
      request(OverviewView, `${installation(id)}/insights`, { query: { days } }),
    runs: (id: number, kind: AgentRunKind | undefined, limit: number) =>
      request(Schema.Array(RunView), `${installation(id)}/runs`, { query: { kind, limit } }),
  };
};

export type Api = ReturnType<typeof createApi>;
