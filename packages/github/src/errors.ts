import { Schema } from "effect";

export class GitHubError extends Schema.TaggedError<GitHubError>()("GitHubError", {
  method: Schema.String,
  path: Schema.String,
  status: Schema.optionalKey(Schema.Number),
  message: Schema.String,
}) {
  get isNotFound(): boolean {
    return this.status === 404;
  }
}

export class WebhookError extends Schema.TaggedError<WebhookError>()("WebhookError", {
  message: Schema.String,
}) {}

export class GitError extends Schema.TaggedError<GitError>()("GitError", {
  command: Schema.String,
  message: Schema.String,
}) {}
