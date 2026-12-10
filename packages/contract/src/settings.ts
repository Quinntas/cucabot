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
});
export type InstallationSettings = typeof InstallationSettings.Type;

export const decodeSettings = (raw: unknown): InstallationSettings =>
  Option.getOrElse(Schema.decodeUnknownOption(InstallationSettings)(raw), () => ({}));

export const SecretName = Schema.Literals([
  "jira_token",
  "slack_webhook_url",
  "clickup_token",
  "notion_token",
]);
export type SecretName = typeof SecretName.Type;
