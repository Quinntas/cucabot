import { Option, Schema } from "effect";

export const SharedRulesSource = Schema.Struct({
  repo: Schema.String,
  branch: Schema.optionalKey(Schema.String),
  root: Schema.optionalKey(Schema.String),
});
export type SharedRulesSource = typeof SharedRulesSource.Type;

export const JiraSettings = Schema.Struct({
  baseUrl: Schema.String,
  email: Schema.String,
});
export type JiraSettings = typeof JiraSettings.Type;

export const ClickUpSettings = Schema.Struct({
  workspaceId: Schema.optionalKey(Schema.String),
  listId: Schema.optionalKey(Schema.String),
  customTaskIds: Schema.optionalKey(Schema.Boolean),
});
export type ClickUpSettings = typeof ClickUpSettings.Type;

export const NotionSettings = Schema.Struct({
  databaseId: Schema.String,
});
export type NotionSettings = typeof NotionSettings.Type;

export const SpendOverCapAction = Schema.Literals(["downgrade", "pause"]);
export type SpendOverCapAction = typeof SpendOverCapAction.Type;

/** Monthly LLM spend controls. Only the org-level value applies (per-repo copies are ignored). */
export const SpendSettings = Schema.Struct({
  /** Estimated USD per calendar month (UTC) across all repositories. */
  monthlyCapUsd: Schema.Number.check(Schema.isGreaterThan(0)),
  /** Show a warning once spend reaches this share of the cap (1–100, default 80). */
  warnPercent: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(100)),
  ),
  /** Over the cap: `downgrade` runs reviews on the fast model, `pause` stops LLM jobs. */
  overCap: Schema.optionalKey(SpendOverCapAction),
});
export type SpendSettings = typeof SpendSettings.Type;

export const MCP_SERVER_SLOTS = [1, 2, 3, 4, 5] as const;
export const McpServerSlot = Schema.Literals(MCP_SERVER_SLOTS);
export type McpServerSlot = typeof McpServerSlot.Type;

/**
 * A remote MCP server (Streamable HTTP) cucabot may call for review context. Only the
 * tools listed in `allowedTools` are ever offered to the model (deny by default). The
 * optional bearer token is the encrypted secret `mcp_token_<slot>`.
 */
export const McpServerSettings = Schema.Struct({
  slot: McpServerSlot,
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,31}$/)),
  url: Schema.String.check(Schema.isPattern(/^https?:\/\//)),
  allowedTools: Schema.Array(Schema.String),
  /** Header that carries the token; defaults to `Authorization: Bearer <token>`. */
  authHeader: Schema.optionalKey(Schema.String),
});
export type McpServerSettings = typeof McpServerSettings.Type;

export const WebSearchProvider = Schema.Literals(["brave", "tavily"]);
export type WebSearchProvider = typeof WebSearchProvider.Type;

/** Web search for review context; the API key is the encrypted secret `web_search_key`. */
export const WebSearchSettings = Schema.Struct({
  provider: WebSearchProvider,
});
export type WebSearchSettings = typeof WebSearchSettings.Type;

/** Organisation-level (or per-repository override) settings. */
export const InstallationSettings = Schema.Struct({
  /** Repo config layer applied before `.cucabot.json`. */
  defaults: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  sharedRules: Schema.optionalKey(SharedRulesSource),
  jira: Schema.optionalKey(JiraSettings),
  clickup: Schema.optionalKey(ClickUpSettings),
  notion: Schema.optionalKey(NotionSettings),
  digestChannel: Schema.optionalKey(Schema.String),
  spend: Schema.optionalKey(SpendSettings),
  mcpServers: Schema.optionalKey(Schema.Array(McpServerSettings)),
  webSearch: Schema.optionalKey(WebSearchSettings),
});
export type InstallationSettings = typeof InstallationSettings.Type;

export const decodeSettings = (raw: unknown): InstallationSettings =>
  Option.getOrElse(Schema.decodeUnknownOption(InstallationSettings)(raw), () => ({}));

export const SecretName = Schema.Literals([
  "jira_token",
  "slack_webhook_url",
  "clickup_token",
  "notion_token",
  "web_search_key",
  "mcp_token_1",
  "mcp_token_2",
  "mcp_token_3",
  "mcp_token_4",
  "mcp_token_5",
]);
export type SecretName = typeof SecretName.Type;
