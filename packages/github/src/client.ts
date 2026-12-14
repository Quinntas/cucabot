import { Effect, Option, Schema } from "effect";
import type { GitHubError } from "./errors.ts";
import type { RequestOptions, Rest } from "./rest.ts";
import {
  CheckRun,
  CollaboratorPermission,
  Commit,
  Comparison,
  Created,
  CreatedPull,
  FileContent,
  GitCommit,
  GitRef,
  HookDelivery,
  Installation,
  InstallationRepositories,
  IssueComment,
  OrgMembership,
  PullFile,
  PullRequest,
  Reaction,
  Repository,
  ReviewComment,
  Sha,
  Tree,
  User,
  UserInstallations,
  WorkflowJobs,
  WorkflowRun,
} from "./schemas.ts";

export interface RepoCoordinates {
  readonly owner: string;
  readonly repo: string;
}

export type ReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";

export interface DraftReviewComment {
  readonly path: string;
  readonly line: number;
  readonly startLine?: number;
  readonly body: string;
}

export interface CreateReviewInput {
  readonly commitId: string;
  readonly body: string;
  readonly event: ReviewEvent;
  readonly comments: ReadonlyArray<DraftReviewComment>;
}

export type FileChange =
  | { readonly path: string; readonly content: string }
  | { readonly path: string; readonly deleted: true };

interface TreeItem {
  readonly path: string;
  readonly mode: "100644";
  readonly type: "blob";
  readonly sha: string | null;
}

export interface CommitFilesInput {
  readonly branch: string;
  readonly message: string;
  readonly changes: ReadonlyArray<FileChange>;
}

export type CommentKind = "issue" | "review";

export type ReactionContent = "+1" | "-1" | "eyes" | "rocket" | "confused" | "heart";

export interface CheckRunAnnotation {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly level: "notice" | "warning" | "failure";
  readonly title: string;
  readonly message: string;
}

export interface CheckRunInput {
  readonly name: string;
  readonly headSha: string;
  readonly status: "queued" | "in_progress" | "completed";
  readonly conclusion?:
    | "success"
    | "failure"
    | "neutral"
    | "action_required"
    | "skipped"
    | "cancelled";
  readonly detailsUrl?: string;
  readonly externalId?: string;
  readonly title?: string;
  readonly summary?: string;
  readonly text?: string;
  readonly annotations?: ReadonlyArray<CheckRunAnnotation>;
}

const repoPath = ({ owner, repo }: RepoCoordinates) =>
  `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

const decodeBase64 = (content: string): string => Buffer.from(content, "base64").toString("utf8");

const commentPath = (kind: CommentKind) =>
  kind === "issue" ? "issues/comments" : "pulls/comments";

const checkRunBody = (input: CheckRunInput) => ({
  name: input.name,
  head_sha: input.headSha,
  status: input.status,
  ...(input.conclusion === undefined ? {} : { conclusion: input.conclusion }),
  ...(input.detailsUrl === undefined ? {} : { details_url: input.detailsUrl }),
  ...(input.externalId === undefined ? {} : { external_id: input.externalId }),
  ...(input.title === undefined
    ? {}
    : {
        output: {
          title: input.title,
          summary: input.summary ?? "",
          ...(input.text === undefined ? {} : { text: input.text }),
          ...(input.annotations === undefined || input.annotations.length === 0
            ? {}
            : {
                annotations: input.annotations.slice(0, 50).map((annotation) => ({
                  path: annotation.path,
                  start_line: annotation.startLine,
                  end_line: Math.max(annotation.startLine, annotation.endLine),
                  annotation_level: annotation.level,
                  title: annotation.title.slice(0, 255),
                  message: annotation.message.slice(0, 64_000),
                })),
              }),
        },
      }),
});

/** Typed GitHub REST operations used by cucabot, built on a `Rest` transport. */
export const makeGitHubClient = (rest: Rest) => {
  const getInstallation = (installationId: number) =>
    rest.json(Installation, { path: `/app/installations/${installationId}` });

  /** App-level (JWT client only): the App's installation on an organisation, if any. */
  const getOrgInstallation = (org: string) =>
    rest.json(Installation, { path: `/orgs/${encodeURIComponent(org)}/installation` }).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (error) => error.isNotFound,
        () => Effect.succeed(Option.none<Installation>()),
      ),
    );

  const listInstallationRepositories = () => {
    const page = (
      number: number,
      acc: ReadonlyArray<Repository>,
    ): Effect.Effect<ReadonlyArray<Repository>, GitHubError> =>
      rest
        .json(InstallationRepositories, {
          path: "/installation/repositories",
          query: { per_page: 100, page: number },
        })
        .pipe(
          Effect.flatMap((result) => {
            const all = [...acc, ...result.repositories];
            return result.repositories.length < 100 || all.length >= result.total_count
              ? Effect.succeed(all)
              : page(number + 1, all);
          }),
        );
    return page(1, []);
  };

  const listUserInstallations = () => {
    const page = (
      number: number,
      acc: ReadonlyArray<Installation>,
    ): Effect.Effect<ReadonlyArray<Installation>, GitHubError> =>
      rest
        .json(UserInstallations, {
          path: "/user/installations",
          query: { per_page: 100, page: number },
        })
        .pipe(
          Effect.flatMap((result) => {
            const all = [...acc, ...result.installations];
            return result.installations.length < 100 || all.length >= result.total_count
              ? Effect.succeed(all)
              : page(number + 1, all);
          }),
        );
    return page(1, []);
  };

  const getAuthenticatedUser = () => rest.json(User, { path: "/user" });

  /** The signed-in user's active organisation memberships. */
  const listUserOrgMemberships = () =>
    rest.paginate(OrgMembership, {
      path: "/user/memberships/orgs",
      query: { state: "active" },
    });

  /** The signed-in user's role in an organisation (`admin` or `member`). */
  const getOrgMembershipRole = (org: string) =>
    rest
      .json(Schema.Struct({ role: Schema.String, state: Schema.String }), {
        path: `/user/memberships/orgs/${encodeURIComponent(org)}`,
      })
      .pipe(
        Effect.map((membership) =>
          membership.state === "active" && membership.role === "admin"
            ? ("admin" as const)
            : ("member" as const),
        ),
      );

  const getRepository = (coordinates: RepoCoordinates) =>
    rest.json(Repository, { path: repoPath(coordinates) });

  const getPull = (coordinates: RepoCoordinates, number: number) =>
    rest.json(PullRequest, { path: `${repoPath(coordinates)}/pulls/${number}` });

  /** App-level (JWT client only): recent webhook deliveries, newest first. */
  const listHookDeliveries = (perPage = 100) =>
    rest.json(Schema.Array(HookDelivery), {
      path: "/app/hook/deliveries",
      query: { per_page: Math.min(100, Math.max(1, perPage)) },
    });

  /** App-level (JWT client only): one webhook delivery. */
  const getHookDelivery = (deliveryId: number) =>
    rest.json(HookDelivery, { path: `/app/hook/deliveries/${deliveryId}` });

  /** App-level (JWT client only): asks GitHub to send a delivery again. */
  const redeliverHookDelivery = (deliveryId: number) =>
    rest.noContent({
      method: "POST",
      path: `/app/hook/deliveries/${deliveryId}/attempts`,
      retry: false,
    });

  const listOpenPulls = (coordinates: RepoCoordinates) =>
    rest.paginate(
      PullRequest,
      { path: `${repoPath(coordinates)}/pulls`, query: { state: "open" } },
      300,
    );

  const listPullFiles = (coordinates: RepoCoordinates, number: number) =>
    rest.paginate(PullFile, { path: `${repoPath(coordinates)}/pulls/${number}/files` });

  const listPullCommits = (coordinates: RepoCoordinates, number: number) =>
    rest.paginate(Commit, { path: `${repoPath(coordinates)}/pulls/${number}/commits` }, 250);

  const compare = (coordinates: RepoCoordinates, base: string, head: string) =>
    rest.json(Comparison, {
      path: `${repoPath(coordinates)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`,
    });

  const getFileContent = (coordinates: RepoCoordinates, path: string, ref: string) => {
    if (
      path.includes("\\") ||
      path.includes("\0") ||
      path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      return Effect.succeed(Option.none<string>());
    }
    return rest
      .json(FileContent, {
        path: `${repoPath(coordinates)}/contents/${encodePath(path)}`,
        query: { ref },
      })
      .pipe(
        Effect.map((file) =>
          file.type === "file" && file.content !== undefined
            ? Option.some(decodeBase64(file.content))
            : Option.none<string>(),
        ),
        Effect.catchIf(
          (error) => error.isNotFound,
          () => Effect.succeed(Option.none<string>()),
        ),
      );
  };

  const getTree = (coordinates: RepoCoordinates, sha: string) =>
    rest.json(Tree, {
      path: `${repoPath(coordinates)}/git/trees/${encodeURIComponent(sha)}`,
      query: { recursive: 1 },
    });

  const createReview = (coordinates: RepoCoordinates, number: number, input: CreateReviewInput) =>
    rest
      .json(Schema.Struct({ id: Schema.Number }), {
        method: "POST",
        path: `${repoPath(coordinates)}/pulls/${number}/reviews`,
        // Each attempt must recheck whether the PR is still eligible for publication.
        retry: false,
        body: {
          commit_id: input.commitId,
          body: input.body,
          event: input.event,
          comments: input.comments.map((comment) => ({
            path: comment.path,
            line: comment.line,
            side: "RIGHT",
            body: comment.body,
            ...(comment.startLine === undefined || comment.startLine >= comment.line
              ? {}
              : { start_line: comment.startLine, start_side: "RIGHT" }),
          })),
        },
      })
      .pipe(Effect.map((review) => review.id));

  const listReviewComments = (coordinates: RepoCoordinates, number: number) =>
    rest.paginate(ReviewComment, { path: `${repoPath(coordinates)}/pulls/${number}/comments` });

  const listReviewCommentsForReview = (
    coordinates: RepoCoordinates,
    number: number,
    reviewId: number,
  ) =>
    rest.paginate(ReviewComment, {
      path: `${repoPath(coordinates)}/pulls/${number}/reviews/${reviewId}/comments`,
    });

  const getReviewComment = (coordinates: RepoCoordinates, commentId: number) =>
    rest.json(ReviewComment, { path: `${repoPath(coordinates)}/pulls/comments/${commentId}` });

  const replyToReviewComment = (
    coordinates: RepoCoordinates,
    number: number,
    commentId: number,
    body: string,
  ) =>
    rest.json(Created, {
      method: "POST",
      path: `${repoPath(coordinates)}/pulls/${number}/comments/${commentId}/replies`,
      body: { body },
    });

  const listIssueComments = (coordinates: RepoCoordinates, number: number) =>
    rest.paginate(
      IssueComment,
      { path: `${repoPath(coordinates)}/issues/${number}/comments` },
      500,
    );

  const getIssueComment = (coordinates: RepoCoordinates, commentId: number) =>
    rest.json(IssueComment, { path: `${repoPath(coordinates)}/issues/comments/${commentId}` });

  const createIssueComment = (
    coordinates: RepoCoordinates,
    number: number,
    body: string,
    options?: Pick<RequestOptions, "retry">,
  ) =>
    rest.json(Created, {
      method: "POST",
      path: `${repoPath(coordinates)}/issues/${number}/comments`,
      body: { body },
      ...options,
    });

  const updateIssueComment = (
    coordinates: RepoCoordinates,
    commentId: number,
    body: string,
    options?: Pick<RequestOptions, "retry">,
  ) =>
    rest.json(Created, {
      method: "PATCH",
      path: `${repoPath(coordinates)}/issues/comments/${commentId}`,
      body: { body },
      ...options,
    });

  const deleteIssueComment = (coordinates: RepoCoordinates, commentId: number) =>
    rest.noContent({
      method: "DELETE",
      path: `${repoPath(coordinates)}/issues/comments/${commentId}`,
    });

  const addReaction = (
    coordinates: RepoCoordinates,
    kind: CommentKind,
    commentId: number,
    content: ReactionContent,
  ) =>
    rest.noContent({
      method: "POST",
      path: `${repoPath(coordinates)}/${commentPath(kind)}/${commentId}/reactions`,
      body: { content },
    });

  const listReactions = (coordinates: RepoCoordinates, kind: CommentKind, commentId: number) =>
    rest.paginate(
      Reaction,
      { path: `${repoPath(coordinates)}/${commentPath(kind)}/${commentId}/reactions` },
      200,
    );

  /** Adds labels to an issue or pull request (creating missing labels with GitHub's default color). */
  const addLabels = (coordinates: RepoCoordinates, number: number, labels: ReadonlyArray<string>) =>
    rest.noContent({
      method: "POST",
      path: `${repoPath(coordinates)}/issues/${number}/labels`,
      body: { labels },
    });

  const removeLabel = (coordinates: RepoCoordinates, number: number, label: string) =>
    rest
      .noContent({
        method: "DELETE",
        path: `${repoPath(coordinates)}/issues/${number}/labels/${encodeURIComponent(label)}`,
        retry: false,
      })
      .pipe(
        Effect.catchIf(
          (error) => error.status === 404,
          () => Effect.void,
        ),
      );

  /** Creates a repository label; an existing label (422) is left as it is. */
  const ensureLabel = (
    coordinates: RepoCoordinates,
    label: { readonly name: string; readonly color: string; readonly description: string },
  ) =>
    rest
      .noContent({
        method: "POST",
        path: `${repoPath(coordinates)}/labels`,
        body: label,
        retry: false,
      })
      .pipe(
        Effect.catchIf(
          (error) => error.status === 422,
          () => Effect.void,
        ),
      );

  const requestReviewers = (
    coordinates: RepoCoordinates,
    number: number,
    reviewers: ReadonlyArray<string>,
  ) =>
    rest.noContent({
      method: "POST",
      path: `${repoPath(coordinates)}/pulls/${number}/requested_reviewers`,
      body: { reviewers },
      retry: false,
    });

  /** Recent commits touching a path on the default branch (newest first). */
  const listCommitsForPath = (coordinates: RepoCoordinates, path: string, perPage = 30) =>
    rest.json(Schema.Array(Commit), {
      path: `${repoPath(coordinates)}/commits`,
      query: { path, per_page: Math.min(100, Math.max(1, perPage)) },
    });

  /** A user's permission on the repository (`admin`, `maintain`, `write`, `triage`, `read`, `none`). */
  const getCollaboratorPermission = (coordinates: RepoCoordinates, username: string) =>
    rest
      .json(CollaboratorPermission, {
        path: `${repoPath(coordinates)}/collaborators/${encodeURIComponent(username)}/permission`,
      })
      .pipe(Effect.map((result) => result.permission));

  const createCheckRun = (
    coordinates: RepoCoordinates,
    input: CheckRunInput,
    options?: Pick<RequestOptions, "retry">,
  ) =>
    rest
      .json(CheckRun, {
        method: "POST",
        path: `${repoPath(coordinates)}/check-runs`,
        body: checkRunBody(input),
        ...options,
      })
      .pipe(Effect.map((run) => run.id));

  const listInProgressChecks = (coordinates: RepoCoordinates, sha: string, name: string) =>
    Effect.gen(function* () {
      const check = Schema.Struct({ id: Schema.Number, external_id: Schema.NullOr(Schema.String) });
      const response = Schema.Struct({ check_runs: Schema.Array(check) });
      const checks: Array<typeof check.Type> = [];
      const perPage = 100;
      for (let page = 1; ; page += 1) {
        const result = yield* rest.json(response, {
          path: `${repoPath(coordinates)}/commits/${encodeURIComponent(sha)}/check-runs`,
          query: {
            check_name: name,
            filter: "all",
            status: "in_progress",
            per_page: perPage,
            page,
          },
        });
        checks.push(...result.check_runs);
        if (result.check_runs.length < perPage) return checks;
      }
    });

  const updateCheckRun = (coordinates: RepoCoordinates, checkRunId: number, input: CheckRunInput) =>
    rest.noContent({
      method: "PATCH",
      path: `${repoPath(coordinates)}/check-runs/${checkRunId}`,
      body: checkRunBody(input),
    });

  const getWorkflowRun = (coordinates: RepoCoordinates, runId: number) =>
    rest.json(WorkflowRun, { path: `${repoPath(coordinates)}/actions/runs/${runId}` });

  const listWorkflowRunJobs = (coordinates: RepoCoordinates, runId: number) =>
    rest
      .json(WorkflowJobs, {
        path: `${repoPath(coordinates)}/actions/runs/${runId}/jobs`,
        query: { per_page: 100, filter: "latest" },
      })
      .pipe(Effect.map((result) => result.jobs));

  const getJobLogs = (coordinates: RepoCoordinates, jobId: number) =>
    rest.text({ path: `${repoPath(coordinates)}/actions/jobs/${jobId}/logs`, accept: "*/*" });

  const getBranchSha = (coordinates: RepoCoordinates, branch: string) =>
    rest
      .json(GitRef, { path: `${repoPath(coordinates)}/git/ref/heads/${encodePath(branch)}` })
      .pipe(Effect.map((ref) => ref.object.sha));

  const createBranch = (coordinates: RepoCoordinates, branch: string, sha: string) =>
    rest.noContent({
      method: "POST",
      path: `${repoPath(coordinates)}/git/refs`,
      body: { ref: `refs/heads/${branch}`, sha },
    });

  /** Commits file changes on top of a branch through the Git Data API. */
  const commitFiles = Effect.fn("GitHub.commitFiles")(function* (
    coordinates: RepoCoordinates,
    input: CommitFilesInput,
  ) {
    const base = repoPath(coordinates);
    const parentSha = yield* getBranchSha(coordinates, input.branch);
    const parent = yield* rest.json(GitCommit, { path: `${base}/git/commits/${parentSha}` });
    const entries = yield* Effect.forEach(
      input.changes,
      (change): Effect.Effect<TreeItem, GitHubError> =>
        "deleted" in change
          ? Effect.succeed({ path: change.path, mode: "100644", type: "blob", sha: null })
          : rest
              .json(Sha, {
                method: "POST",
                path: `${base}/git/blobs`,
                body: { content: change.content, encoding: "utf-8" },
              })
              .pipe(
                Effect.map((blob): TreeItem => ({
                  path: change.path,
                  mode: "100644",
                  type: "blob",
                  sha: blob.sha,
                })),
              ),
      { concurrency: 4 },
    );
    const tree = yield* rest.json(Sha, {
      method: "POST",
      path: `${base}/git/trees`,
      body: { base_tree: parent.tree.sha, tree: entries },
    });
    const commit = yield* rest.json(Sha, {
      method: "POST",
      path: `${base}/git/commits`,
      body: { message: input.message, tree: tree.sha, parents: [parentSha] },
    });
    yield* rest.noContent({
      method: "PATCH",
      path: `${base}/git/refs/heads/${encodePath(input.branch)}`,
      body: { sha: commit.sha, force: false },
    });
    return commit.sha;
  });

  const createPull = (
    coordinates: RepoCoordinates,
    input: {
      readonly title: string;
      readonly head: string;
      readonly base: string;
      readonly body: string;
    },
  ) =>
    rest.json(CreatedPull, {
      method: "POST",
      path: `${repoPath(coordinates)}/pulls`,
      body: input,
    });

  /** Best-effort GraphQL helper to resolve the PR review thread containing a given review comment id. */
  const ResolveThreadMutationResponse = Schema.Struct({
    data: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          resolveReviewThread: Schema.NullOr(
            Schema.Struct({
              thread: Schema.NullOr(Schema.Struct({ isResolved: Schema.Boolean })),
            }),
          ),
        }),
      ),
    ),
    errors: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  });

  const resolveReviewThreadsByCommentIds = (
    coordinates: RepoCoordinates,
    number: number,
    commentIds: ReadonlyArray<number>,
  ): Effect.Effect<ReadonlyArray<number>, GitHubError> => {
    const targetIds = new Set(commentIds);
    if (targetIds.size === 0) {
      return Effect.succeed([]);
    }
    return rest
      .json(
        Schema.Struct({
          data: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                repository: Schema.NullOr(
                  Schema.Struct({
                    pullRequest: Schema.NullOr(
                      Schema.Struct({
                        reviewThreads: Schema.Struct({
                          nodes: Schema.Array(
                            Schema.Struct({
                              id: Schema.String,
                              isResolved: Schema.Boolean,
                              comments: Schema.Struct({
                                nodes: Schema.Array(
                                  Schema.Struct({
                                    databaseId: Schema.NullOr(Schema.Number),
                                  }),
                                ),
                              }),
                            }),
                          ),
                        }),
                      }),
                    ),
                  }),
                ),
              }),
            ),
          ),
          errors: Schema.optionalKey(Schema.Array(Schema.Unknown)),
        }),
        {
          method: "POST",
          path: "/graphql",
          body: {
            query: `query($owner: String!, $repo: String!, $number: Int!) {
              repository(owner: $owner, name: $repo) {
                pullRequest(number: $number) {
                  reviewThreads(first: 100) {
                    nodes {
                      id
                      isResolved
                      comments(first: 10) {
                        nodes { databaseId }
                      }
                    }
                  }
                }
              }
            }`,
            variables: { owner: coordinates.owner, repo: coordinates.repo, number },
          },
        },
      )
      .pipe(
        Effect.flatMap((response) => {
          if (response.errors !== undefined && response.errors.length > 0) {
            return Effect.succeed<ReadonlyArray<number>>([]);
          }
          const threads = response.data?.repository?.pullRequest?.reviewThreads.nodes ?? [];
          const matches = threads.flatMap((thread) => {
            if (thread.isResolved) {
              return [];
            }
            const matched = thread.comments.nodes.find(
              (comment) => comment.databaseId !== null && targetIds.has(comment.databaseId),
            );
            return matched?.databaseId !== null && matched?.databaseId !== undefined
              ? [{ threadId: thread.id, commentId: matched.databaseId }]
              : [];
          });
          return Effect.forEach(
            matches,
            ({ threadId, commentId }) =>
              rest
                .json(ResolveThreadMutationResponse, {
                  method: "POST",
                  path: "/graphql",
                  body: {
                    query: `mutation($threadId: ID!) {
                      resolveReviewThread(input: { threadId: $threadId }) {
                        thread { isResolved }
                      }
                    }`,
                    variables: { threadId },
                  },
                })
                .pipe(
                  Effect.map((result) =>
                    (result.errors === undefined || result.errors.length === 0) &&
                    result.data?.resolveReviewThread?.thread?.isResolved === true
                      ? [commentId]
                      : [],
                  ),
                ),
            { concurrency: 4 },
          ).pipe(Effect.map((nested) => nested.flat()));
        }),
      );
  };

  const resolveReviewThreadByCommentId = (
    coordinates: RepoCoordinates,
    number: number,
    commentId: number,
  ): Effect.Effect<boolean, GitHubError> =>
    resolveReviewThreadsByCommentIds(coordinates, number, [commentId]).pipe(
      Effect.map((resolved) => resolved.includes(commentId)),
    );

  return {
    getInstallation,
    getOrgInstallation,
    listInstallationRepositories,
    listUserInstallations,
    getAuthenticatedUser,
    listUserOrgMemberships,
    getOrgMembershipRole,
    getRepository,
    getPull,
    listOpenPulls,
    listHookDeliveries,
    getHookDelivery,
    redeliverHookDelivery,
    listPullFiles,
    listPullCommits,
    compare,
    getFileContent,
    getTree,
    createReview,
    listReviewComments,
    listReviewCommentsForReview,
    getReviewComment,
    replyToReviewComment,
    resolveReviewThreadByCommentId,
    resolveReviewThreadsByCommentIds,
    listIssueComments,
    getIssueComment,
    createIssueComment,
    updateIssueComment,
    deleteIssueComment,
    addReaction,
    listReactions,
    addLabels,
    removeLabel,
    ensureLabel,
    requestReviewers,
    listCommitsForPath,
    getCollaboratorPermission,
    createCheckRun,
    listInProgressChecks,
    updateCheckRun,
    getWorkflowRun,
    listWorkflowRunJobs,
    getJobLogs,
    getBranchSha,
    createBranch,
    commitFiles,
    createPull,
  };
};

export type GitHubClient = ReturnType<typeof makeGitHubClient>;
