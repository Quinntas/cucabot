/**
 * Review-time research: asks allowlisted MCP tools and web search for context the
 * reviewer needs. Every lookup fails open; research never fails a review.
 */
import type { ResearchSettings } from "@cucabot/config";
import type { McpServerSettings, SecretName } from "@cucabot/contract";
import type { Llm } from "@cucabot/llm";
import { Tenancy } from "@cucabot/tenancy";
import { Config, Context, Duration, Effect, Layer, Option, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { lookup } from "node:dns/promises";
import {
  allowedTools,
  MCP_PROTOCOL_VERSION,
  parseRpcReply,
  ToolCallResult,
  toolResultText,
  ToolsListResult,
} from "./mcp.ts";
import { destinationProblem, isPrivateAddress } from "./network.ts";
import {
  acceptedCalls,
  type AvailableTool,
  PLANNER_SYSTEM,
  plannerPrompt,
  type ResearchCall,
  ResearchPlan,
  type ResearchResult,
  renderResearch,
} from "./plan.ts";
import {
  BraveResponse,
  fromBrave,
  fromTavily,
  renderSearchResults,
  type SearchResult,
  TavilyResponse,
} from "./search.ts";

const TIMEOUT = Duration.seconds(15);
const MAX_TOOL_TEXT = 4_000;

export interface ResearchInput {
  readonly installationId: number;
  readonly repoId: number;
  readonly settings: ResearchSettings;
  readonly title: string;
  readonly description: string;
  readonly paths: ReadonlyArray<string>;
  readonly llm: Llm;
}

export interface ResearchOutcome {
  /** Prompt text for the reviewer; empty when nothing useful came back. */
  readonly context: string;
  /** What was looked up, for the review body. */
  readonly sources: ReadonlyArray<{ readonly label: string; readonly ok: boolean }>;
}

export const emptyResearch: ResearchOutcome = { context: "", sources: [] };

class ResearchFailure extends Schema.TaggedError<ResearchFailure>()("ResearchFailure", {
  message: Schema.String,
}) {}

const fail = (message: string) => new ResearchFailure({ message });

const tokenSecret = (slot: McpServerSettings["slot"]): SecretName => `mcp_token_${slot}`;

export class Research extends Context.Service<
  Research,
  { gather(input: ResearchInput): Effect.Effect<ResearchOutcome> }
>()("@cucabot/research/Research") {
  static readonly layerNoDeps = Layer.effect(
    Research,
    Effect.gen(function* () {
      const tenancy = yield* Tenancy;
      const http = yield* HttpClient.HttpClient;
      const allowPrivateNetworks = yield* Config.Boolean("RESEARCH_ALLOW_PRIVATE_NETWORKS").pipe(
        Config.withDefault(false),
      );

      /** Refuses MCP URLs that point into the server's own network, unless allowed. */
      const checkDestination = (server: McpServerSettings) =>
        Effect.gen(function* () {
          if (allowPrivateNetworks) {
            return;
          }
          const problem = destinationProblem(server.url);
          if (problem !== undefined) {
            return yield* fail(`${server.name}: ${problem}`);
          }
          const host = new URL(server.url).hostname.replace(/^\[|\]$/g, "");
          const addresses = yield* Effect.tryPromise({
            try: () => lookup(host, { all: true }),
            catch: () => fail(`${server.name}: could not resolve ${host}`),
          });
          if (addresses.some((entry) => isPrivateAddress(entry.address))) {
            return yield* fail(`${server.name}: private network address`);
          }
        });

      /** One MCP session: initialize, then run `use` with an RPC function. */
      const withMcp = <A>(
        server: McpServerSettings,
        token: Option.Option<Redacted.Redacted>,
        use: (
          rpc: (method: string, params: unknown) => Effect.Effect<unknown, ResearchFailure>,
        ) => Effect.Effect<A, ResearchFailure>,
      ) =>
        Effect.gen(function* () {
          let nextId = 1;
          let sessionId: string | undefined;
          const headers = (): Record<string, string> => {
            const values: Record<string, string> = {
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": MCP_PROTOCOL_VERSION,
            };
            if (sessionId !== undefined) {
              values["mcp-session-id"] = sessionId;
            }
            if (Option.isSome(token)) {
              const name = (server.authHeader ?? "authorization").toLowerCase();
              const secret = Redacted.value(token.value);
              values[name] = name === "authorization" ? `Bearer ${secret}` : secret;
            }
            return values;
          };
          const post = (message: Record<string, unknown>) =>
            HttpClientRequest.post(server.url).pipe(
              HttpClientRequest.setHeaders(headers()),
              HttpClientRequest.bodyJsonUnsafe(message),
              http.execute,
              // A redirect could lead past the destination check.
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
              Effect.mapError((error) => fail(`${server.name}: ${String(error)}`)),
            );
          const rpc = (method: string, params: unknown) =>
            Effect.gen(function* () {
              const id = nextId++;
              const response = yield* post({ jsonrpc: "2.0", id, method, params });
              if (response.status < 200 || response.status >= 300) {
                return yield* fail(`${server.name}: HTTP ${response.status} on ${method}`);
              }
              sessionId = response.headers["mcp-session-id"] ?? sessionId;
              const text = yield* response.text.pipe(
                Effect.mapError(() => fail(`${server.name}: unreadable reply`)),
              );
              const reply = parseRpcReply(response.headers["content-type"] ?? "", text, id);
              if (reply === undefined) {
                return yield* fail(`${server.name}: no reply to ${method}`);
              }
              if (reply.error !== undefined) {
                return yield* fail(`${server.name}: ${reply.error.message}`);
              }
              return reply.result;
            }).pipe(
              // Covers reading the body too: a server can send headers and then stall.
              Effect.timeout(TIMEOUT),
              Effect.mapError((error) =>
                error._tag === "ResearchFailure"
                  ? error
                  : fail(`${server.name}: ${method} timed out`),
              ),
            );
          yield* checkDestination(server);
          yield* rpc("initialize", {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "cucabot-review", version: "1.0.0" },
          });
          yield* post({ jsonrpc: "2.0", method: "notifications/initialized" }).pipe(
            Effect.timeout(TIMEOUT),
            Effect.ignore,
          );
          return yield* use(rpc);
        });

      const listTools = (server: McpServerSettings, token: Option.Option<Redacted.Redacted>) =>
        withMcp(server, token, (rpc) =>
          rpc("tools/list", {}).pipe(
            Effect.flatMap((result) =>
              Schema.decodeUnknownEffect(ToolsListResult)(result).pipe(
                Effect.mapError(() => fail(`${server.name}: invalid tools/list reply`)),
              ),
            ),
          ),
        ).pipe(
          Effect.map((result) =>
            allowedTools(result.tools, server.allowedTools).map((tool) => ({
              server: server.name,
              tool,
            })),
          ),
        );

      const callTool = (
        server: McpServerSettings,
        token: Option.Option<Redacted.Redacted>,
        call: Extract<ResearchCall, { readonly _tag: "Tool" }>,
      ) =>
        withMcp(server, token, (rpc) =>
          rpc("tools/call", { name: call.tool, arguments: call.arguments }).pipe(
            Effect.flatMap((result) =>
              Schema.decodeUnknownEffect(ToolCallResult)(result).pipe(
                Effect.mapError(() => fail(`${server.name}: invalid tools/call reply`)),
              ),
            ),
          ),
        ).pipe(
          Effect.map((result): ResearchResult => ({
            label: `${server.name} · ${call.tool}`,
            ok: result.isError !== true,
            text: toolResultText(result, MAX_TOOL_TEXT),
          })),
        );

      const search = (
        provider: "brave" | "tavily",
        key: Redacted.Redacted,
        query: string,
      ): Effect.Effect<ReadonlyArray<SearchResult>, ResearchFailure> =>
        (provider === "brave"
          ? HttpClientRequest.get("https://api.search.brave.com/res/v1/web/search").pipe(
              HttpClientRequest.setUrlParams({ q: query, count: "5" }),
              HttpClientRequest.setHeader("x-subscription-token", Redacted.value(key)),
              HttpClientRequest.acceptJson,
              http.execute,
              Effect.flatMap((response) => response.json),
              Effect.flatMap(Schema.decodeUnknownEffect(BraveResponse)),
              Effect.map(fromBrave),
            )
          : HttpClientRequest.post("https://api.tavily.com/search").pipe(
              HttpClientRequest.setHeader("authorization", `Bearer ${Redacted.value(key)}`),
              HttpClientRequest.bodyJsonUnsafe({ query, max_results: 5 }),
              http.execute,
              Effect.flatMap((response) => response.json),
              Effect.flatMap(Schema.decodeUnknownEffect(TavilyResponse)),
              Effect.map(fromTavily),
            )
        ).pipe(
          Effect.timeout(TIMEOUT),
          Effect.mapError((error) => fail(`web search: ${String(error).slice(0, 200)}`)),
        );

      const gather = (input: ResearchInput): Effect.Effect<ResearchOutcome> =>
        Effect.gen(function* () {
          const settings = yield* tenancy.effectiveSettings(input.installationId, input.repoId);
          const servers = input.settings.mcp ? (settings.mcpServers ?? []) : [];
          const searchKey =
            input.settings.webSearch && settings.webSearch !== undefined
              ? yield* tenancy.secret(input.installationId, "web_search_key", input.repoId)
              : Option.none<Redacted.Redacted>();
          if (servers.length === 0 && Option.isNone(searchKey)) {
            return emptyResearch;
          }
          const tokens = new Map(
            yield* Effect.forEach(servers, (server) =>
              tenancy
                .secret(input.installationId, tokenSecret(server.slot), input.repoId)
                .pipe(Effect.map((token) => [server.name, token] as const)),
            ),
          );
          const tokenOf = (name: string) => tokens.get(name) ?? Option.none<Redacted.Redacted>();
          const sources: Array<{ label: string; ok: boolean }> = [];
          const listed = yield* Effect.forEach(
            servers,
            (server) =>
              listTools(server, tokenOf(server.name)).pipe(
                Effect.catch((error) =>
                  Effect.sync(() => {
                    sources.push({ label: `${server.name} (unreachable)`, ok: false });
                    return [] as ReadonlyArray<AvailableTool>;
                  }).pipe(Effect.tap(() => Effect.logWarning(error.message))),
                ),
              ),
            { concurrency: 3 },
          );
          const tools = listed.flat();
          const webSearch = Option.isSome(searchKey);
          if (tools.length === 0 && !webSearch) {
            return { context: "", sources };
          }
          const plan = yield* input.llm
            .generateObject({
              name: "review_research_plan",
              schema: ResearchPlan,
              system: PLANNER_SYSTEM,
              prompt: plannerPrompt({
                title: input.title,
                description: input.description,
                paths: input.paths,
                tools,
                webSearch,
                maxCalls: input.settings.maxCalls,
              }),
            })
            .pipe(Effect.orElseSucceed((): ResearchPlan => ({ calls: [] })));
          const calls = acceptedCalls(plan, tools, webSearch, input.settings.maxCalls);
          const serverByName = new Map(servers.map((server) => [server.name, server] as const));
          const results = yield* Effect.forEach(
            calls,
            (call): Effect.Effect<ResearchResult> => {
              if (call._tag === "Web") {
                return Option.match(searchKey, {
                  onNone: () => Effect.succeed({ label: call.query, ok: false, text: "" }),
                  onSome: (key) =>
                    search(settings.webSearch?.provider ?? "brave", key, call.query).pipe(
                      Effect.map((found): ResearchResult => ({
                        label: `web search: ${call.query}`,
                        ok: found.length > 0,
                        text: renderSearchResults(found),
                      })),
                      Effect.orElseSucceed((): ResearchResult => ({
                        label: `web search: ${call.query}`,
                        ok: false,
                        text: "",
                      })),
                    ),
                });
              }
              const server = serverByName.get(call.server);
              return server === undefined
                ? Effect.succeed({ label: call.tool, ok: false, text: "" })
                : callTool(server, tokenOf(server.name), call).pipe(
                    Effect.orElseSucceed((): ResearchResult => ({
                      label: `${call.server} · ${call.tool}`,
                      ok: false,
                      text: "",
                    })),
                  );
            },
            { concurrency: 3 },
          );
          sources.push(...results.map((result) => ({ label: result.label, ok: result.ok })));
          return { context: renderResearch(results), sources };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Review research failed", cause).pipe(Effect.as(emptyResearch)),
          ),
        );

      return Research.of({ gather });
    }),
  );

  static readonly layer = Research.layerNoDeps.pipe(Layer.provide(FetchHttpClient.layer));
}
