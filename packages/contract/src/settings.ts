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

/** Organisation-level (or per-repository override) settings. */
export const InstallationSettings = Schema.Struct({
  /** Repo config layer applied before `.cucabot.json`. */
  defaults: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  sharedRules: Schema.optionalKey(SharedRulesSource),
  jira: Schema.optionalKey(JiraSettings),
  clickup: Schema.optionalKey(ClickUpSettings),
  notion: Schema.optionalKey(NotionSettings),
  digestChannel: Schema.optionalKey(Schema.String),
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
