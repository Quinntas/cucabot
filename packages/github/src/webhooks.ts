import { Effect, Option, Schema } from "effect";
import { createHmac, timingSafeEqual } from "node:crypto";
import { WebhookError } from "./errors.ts";
import {
  Installation,
  PullRequest,
  Repository,
  ReviewComment,
  User,
  WorkflowRun,
} from "./schemas.ts";

/** Verifies the `X-Hub-Signature-256` header in constant time. */
export const verifySignature = (secret: string, body: string, signature: string | undefined) => {
  if (signature === undefined || !signature.startsWith("sha256=")) {
    return false;
  }
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
};

const InstallationRef = Schema.Struct({ id: Schema.Number });

const RepositorySummary = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  full_name: Schema.String,
  private: Schema.Boolean,
});
export type RepositorySummary = typeof RepositorySummary.Type;

export const InstallationEvent = Schema.Struct({
  action: Schema.String,
  installation: Installation,
  repositories: Schema.optionalKey(Schema.Array(RepositorySummary)),
});

export const InstallationRepositoriesEvent = Schema.Struct({
  action: Schema.String,
  installation: Installation,
  repositories_added: Schema.Array(RepositorySummary),
  repositories_removed: Schema.Array(RepositorySummary),
});

export const PullRequestEvent = Schema.Struct({
  action: Schema.String,
  number: Schema.Int,
  pull_request: PullRequest,
  repository: Repository,
  installation: InstallationRef,
  before: Schema.optionalKey(Schema.String),
  after: Schema.optionalKey(Schema.String),
  sender: User,
});
export type PullRequestEvent = typeof PullRequestEvent.Type;

export const IssueCommentEvent = Schema.Struct({
  action: Schema.String,
  issue: Schema.Struct({
    number: Schema.Int,
    pull_request: Schema.optionalKey(Schema.Struct({ url: Schema.String })),
  }),
  comment: Schema.Struct({
    id: Schema.Number,
    body: Schema.String,
    user: User,
  }),
  repository: Repository,
  installation: InstallationRef,
});
export type IssueCommentEvent = typeof IssueCommentEvent.Type;

export const ReviewCommentEvent = Schema.Struct({
  action: Schema.String,
  comment: ReviewComment,
  pull_request: Schema.Struct({ number: Schema.Int }),
  repository: Repository,
  installation: InstallationRef,
});
export type ReviewCommentEvent = typeof ReviewCommentEvent.Type;

export const PullRequestReviewEvent = Schema.Struct({
  action: Schema.String,
  review: Schema.Struct({
    id: Schema.Number,
    body: Schema.NullOr(Schema.String),
    user: Schema.NullOr(User),
  }),
  pull_request: Schema.Struct({ number: Schema.Int }),
  repository: Repository,
  installation: InstallationRef,
});
export type PullRequestReviewEvent = typeof PullRequestReviewEvent.Type;

export const ReviewThreadEvent = Schema.Struct({
  action: Schema.String,
  thread: Schema.Struct({
    comments: Schema.Array(
      Schema.Struct({
        id: Schema.Number,
        user: Schema.optionalKey(
          Schema.NullOr(
            Schema.Struct({ login: Schema.String, type: Schema.optionalKey(Schema.String) }),
          ),
        ),
      }),
    ),
  }),
  pull_request: Schema.Struct({ number: Schema.Int }),
  repository: Repository,
  installation: InstallationRef,
});
export type ReviewThreadEvent = typeof ReviewThreadEvent.Type;

export const WorkflowRunEvent = Schema.Struct({
  action: Schema.String,
  workflow_run: WorkflowRun,
  repository: Repository,
  installation: InstallationRef,
});
export type WorkflowRunEvent = typeof WorkflowRunEvent.Type;

export const PushEvent = Schema.Struct({
  ref: Schema.String,
  before: Schema.String,
  after: Schema.String,
  deleted: Schema.Boolean,
  repository: Schema.Struct({
    id: Schema.Number,
    name: Schema.String,
    full_name: Schema.String,
    default_branch: Schema.String,
    owner: Schema.Struct({
      login: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
    }),
  }),
  commits: Schema.Array(
    Schema.Struct({
      added: Schema.Array(Schema.String),
      removed: Schema.Array(Schema.String),
      modified: Schema.Array(Schema.String),
    }),
  ),
  installation: InstallationRef,
});
export type PushEvent = typeof PushEvent.Type;

export type WebhookEvent =
  | { readonly _tag: "Installation"; readonly payload: typeof InstallationEvent.Type }
  | {
      readonly _tag: "InstallationRepositories";
      readonly payload: typeof InstallationRepositoriesEvent.Type;
    }
  | { readonly _tag: "PullRequest"; readonly payload: PullRequestEvent }
  | { readonly _tag: "IssueComment"; readonly payload: IssueCommentEvent }
  | { readonly _tag: "ReviewComment"; readonly payload: ReviewCommentEvent }
  | { readonly _tag: "PullRequestReview"; readonly payload: PullRequestReviewEvent }
  | { readonly _tag: "ReviewThread"; readonly payload: ReviewThreadEvent }
  | { readonly _tag: "WorkflowRun"; readonly payload: WorkflowRunEvent }
  | { readonly _tag: "Push"; readonly payload: PushEvent };

const decodeAs = <S extends Schema.Decoder<unknown>, Tag extends WebhookEvent["_tag"]>(
  tag: Tag,
  schema: S,
  body: unknown,
) =>
  Schema.decodeUnknownEffect(schema)(body).pipe(
    Effect.map((payload) => Option.some({ _tag: tag, payload } as const)),
  );

/**
 * Decodes a webhook delivery into a typed event. Events cucabot does not
 * handle decode to `None`.
 */
export const decodeWebhook = (
  eventName: string,
  body: unknown,
): Effect.Effect<Option.Option<WebhookEvent>, WebhookError> => {
  const decoded = ((): Effect.Effect<Option.Option<WebhookEvent>, Schema.SchemaError> => {
    switch (eventName) {
      case "installation":
        return decodeAs("Installation", InstallationEvent, body);
      case "installation_repositories":
        return decodeAs("InstallationRepositories", InstallationRepositoriesEvent, body);
      case "pull_request":
        return decodeAs("PullRequest", PullRequestEvent, body);
      case "issue_comment":
        return decodeAs("IssueComment", IssueCommentEvent, body);
      case "pull_request_review_comment":
        return decodeAs("ReviewComment", ReviewCommentEvent, body);
      case "pull_request_review":
        return decodeAs("PullRequestReview", PullRequestReviewEvent, body);
      case "pull_request_review_thread":
        return decodeAs("ReviewThread", ReviewThreadEvent, body);
      case "workflow_run":
        return decodeAs("WorkflowRun", WorkflowRunEvent, body);
      case "push":
        return decodeAs("Push", PushEvent, body);
      default:
        return Effect.succeed(Option.none());
    }
  })();
  return decoded.pipe(
    Effect.mapError(
      (error) => new WebhookError({ message: `Invalid ${eventName} payload: ${error.message}` }),
    ),
  );
};
