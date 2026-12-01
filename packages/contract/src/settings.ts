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

/** Organisation-level settings stored on the installation row. */
export const InstallationSettings = Schema.Struct({
  /** Repo config layer applied to every repository before `.cucabot.json`. */
  defaults: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  sharedRules: Schema.optionalKey(SharedRulesSource),
  jira: Schema.optionalKey(JiraSettings),
  digestChannel: Schema.optionalKey(Schema.String),
});
export type InstallationSettings = typeof InstallationSettings.Type;

export const decodeSettings = (raw: unknown): InstallationSettings =>
  Option.getOrElse(Schema.decodeUnknownOption(InstallationSettings)(raw), () => ({}));

export const SecretName = Schema.Literals(["jira_token", "slack_webhook_url"]);
export type SecretName = typeof SecretName.Type;
