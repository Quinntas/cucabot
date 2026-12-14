import { Effect, Schema } from "effect";

const withDefault =
  <S extends Schema.Top>(value: S["Encoded"]) =>
  (self: S) =>
    self.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const User = Schema.Struct({
  login: Schema.String,
  id: Schema.Number,
  type: Schema.String.pipe(withDefault("User")),
});
export type User = typeof User.Type;

export const Label = Schema.Struct({ name: Schema.String });

const RepoRefSummary = Schema.Struct({
  id: Schema.Number,
  full_name: Schema.String,
});

/** One delivery of the App's webhook (`GET /app/hook/deliveries`). */
export const HookDelivery = Schema.Struct({
  id: Schema.Number,
  guid: Schema.String,
  delivered_at: Schema.String,
  redelivery: Schema.Boolean,
  duration: Schema.Number,
  status: Schema.String,
  status_code: Schema.Number,
  event: Schema.String,
  action: Schema.NullOr(Schema.String).pipe(withDefault(null)),
  installation_id: Schema.NullOr(Schema.Number).pipe(withDefault(null)),
  repository_id: Schema.NullOr(Schema.Number).pipe(withDefault(null)),
});
export type HookDelivery = typeof HookDelivery.Type;

export const PullRequest = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.Literals(["open", "closed"]),
  draft: Schema.Boolean.pipe(withDefault(false)),
  merged: Schema.Boolean.pipe(withDefault(false)),
  merged_at: Schema.NullOr(Schema.String),
  closed_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  html_url: Schema.String,
  user: User,
  labels: Schema.Array(Label).pipe(withDefault([])),
  updated_at: Schema.optionalKey(Schema.String),
  requested_reviewers: Schema.optionalKey(Schema.Array(User)),
  head: Schema.Struct({
    sha: Schema.String,
    ref: Schema.String,
    repo: Schema.NullOr(RepoRefSummary),
  }),
  base: Schema.Struct({
    sha: Schema.String,
    ref: Schema.String,
    repo: RepoRefSummary,
  }),
  additions: Schema.Number.pipe(withDefault(0)),
  deletions: Schema.Number.pipe(withDefault(0)),
  changed_files: Schema.Number.pipe(withDefault(0)),
});
export type PullRequest = typeof PullRequest.Type;

export const PullFileStatus = Schema.Literals([
  "added",
  "removed",
  "modified",
  "renamed",
  "copied",
  "changed",
  "unchanged",
]);

export const PullFile = Schema.Struct({
  filename: Schema.String,
  status: PullFileStatus,
  additions: Schema.Number,
  deletions: Schema.Number,
  changes: Schema.Number,
  patch: Schema.optionalKey(Schema.String),
  previous_filename: Schema.optionalKey(Schema.String),
});
export type PullFile = typeof PullFile.Type;

export const IssueComment = Schema.Struct({
  id: Schema.Number,
  body: Schema.String.pipe(withDefault("")),
  user: Schema.NullOr(User),
  created_at: Schema.String,
  html_url: Schema.String,
});
export type IssueComment = typeof IssueComment.Type;

export const ReviewComment = Schema.Struct({
  id: Schema.Number,
  body: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number).pipe(withDefault(null)),
  original_line: Schema.NullOr(Schema.Number).pipe(withDefault(null)),
  diff_hunk: Schema.String.pipe(withDefault("")),
  commit_id: Schema.String,
  user: Schema.NullOr(User),
  in_reply_to_id: Schema.optionalKey(Schema.Number),
  created_at: Schema.String,
  html_url: Schema.String,
});
export type ReviewComment = typeof ReviewComment.Type;

export const Reaction = Schema.Struct({
  content: Schema.String,
  user: Schema.NullOr(User),
});
export type Reaction = typeof Reaction.Type;

export const TreeEntry = Schema.Struct({
  path: Schema.String,
  type: Schema.String,
  sha: Schema.String,
  size: Schema.optionalKey(Schema.Number),
});
export type TreeEntry = typeof TreeEntry.Type;

export const Tree = Schema.Struct({
  sha: Schema.String,
  truncated: Schema.Boolean.pipe(withDefault(false)),
  tree: Schema.Array(TreeEntry),
});

export const FileContent = Schema.Struct({
  type: Schema.String,
  encoding: Schema.optionalKey(Schema.String),
  content: Schema.optionalKey(Schema.String),
  sha: Schema.String,
  size: Schema.Number,
});

export const Repository = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  full_name: Schema.String,
  owner: Schema.Struct({ login: Schema.String }),
  default_branch: Schema.String.pipe(withDefault("main")),
  private: Schema.Boolean.pipe(withDefault(true)),
});
export type Repository = typeof Repository.Type;

export const InstallationRepositories = Schema.Struct({
  total_count: Schema.Number,
  repositories: Schema.Array(Repository),
});

export const InstallationAccount = Schema.Struct({
  login: Schema.String,
  id: Schema.Number,
  type: Schema.String,
});

export const Installation = Schema.Struct({
  id: Schema.Number,
  account: InstallationAccount,
  suspended_at: Schema.NullOr(Schema.String).pipe(withDefault(null)),
});
export type Installation = typeof Installation.Type;

export const UserInstallations = Schema.Struct({
  total_count: Schema.Number,
  installations: Schema.Array(Installation),
});

/** One entry of `GET /user/memberships/orgs`. */
export const OrgMembership = Schema.Struct({
  state: Schema.String,
  role: Schema.String,
  organization: Schema.Struct({ login: Schema.String, id: Schema.Number }),
});
export type OrgMembership = typeof OrgMembership.Type;

export const InstallationToken = Schema.Struct({
  token: Schema.String,
  expires_at: Schema.String,
});

export const WorkflowRun = Schema.Struct({
  id: Schema.Number,
  name: Schema.NullOr(Schema.String).pipe(withDefault(null)),
  head_sha: Schema.String,
  head_branch: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String).pipe(withDefault(null)),
  conclusion: Schema.NullOr(Schema.String),
  event: Schema.String,
  html_url: Schema.String,
  run_attempt: Schema.Number.pipe(withDefault(1)),
  pull_requests: Schema.Array(
    Schema.Struct({
      number: Schema.Int,
      head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
      base: Schema.Struct({ ref: Schema.String }),
    }),
  ).pipe(withDefault([])),
});
export type WorkflowRun = typeof WorkflowRun.Type;

export const WorkflowJob = Schema.Struct({
  id: Schema.Number,
  name: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  steps: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      number: Schema.Number,
      conclusion: Schema.NullOr(Schema.String),
    }),
  ).pipe(withDefault([])),
});
export type WorkflowJob = typeof WorkflowJob.Type;

export const WorkflowJobs = Schema.Struct({
  total_count: Schema.Number,
  jobs: Schema.Array(WorkflowJob),
});

export const Commit = Schema.Struct({
  sha: Schema.String,
  commit: Schema.Struct({
    message: Schema.String,
    author: Schema.NullOr(Schema.Struct({ name: Schema.String, date: Schema.String })),
  }),
  author: Schema.NullOr(User),
});
export type Commit = typeof Commit.Type;

export const Comparison = Schema.Struct({
  status: Schema.Literals(["ahead", "behind", "diverged", "identical"]),
  files: Schema.Array(PullFile).pipe(withDefault([])),
});
export type Comparison = typeof Comparison.Type;

export const GitRef = Schema.Struct({ object: Schema.Struct({ sha: Schema.String }) });
export const GitCommit = Schema.Struct({
  sha: Schema.String,
  tree: Schema.Struct({ sha: Schema.String }),
});
export const Sha = Schema.Struct({ sha: Schema.String });
export const Created = Schema.Struct({ id: Schema.Number, html_url: Schema.String });
export const CollaboratorPermission = Schema.Struct({
  permission: Schema.String,
  role_name: Schema.optionalKey(Schema.String),
});
export const CreatedPull = Schema.Struct({ number: Schema.Int, html_url: Schema.String });
export const CheckRun = Schema.Struct({ id: Schema.Number });
