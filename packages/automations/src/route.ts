import { type Command, hasCheckedRereviewBox, parseCommand } from "@cucabot/commands";
import {
  hasMarker,
  type PullRequest,
  type ReactionContent,
  type RepositorySummary,
  type WebhookEvent,
} from "@cucabot/github";
import type { EnqueueOptions, Job } from "@cucabot/jobs";
import type { InstallationInput, RepositoryInput } from "@cucabot/tenancy";
import { Data, Option } from "effect";
import {
  type AutoPullTrigger,
  PUSH_REVIEW_DELAY,
  renderWorkingStatus,
  type WorkingStatusKind,
} from "./status.ts";

export interface RepoRef {
  readonly installationId: number;
  readonly repoId: number;
  readonly owner: string;
  readonly repo: string;
}

/** Side effects a webhook delivery asks for; executed by `Automations.ingest`. */
export type Action = Data.TaggedEnum<{
  Enqueue: { readonly job: Job; readonly options: EnqueueOptions };
  UpsertInstallation: {
    readonly installation: InstallationInput;
    readonly repositories: ReadonlyArray<RepositoryInput>;
  };
  RemoveInstallation: { readonly installationId: number };
  SuspendInstallation: { readonly installationId: number; readonly suspended: boolean };
  UpsertRepositories: {
    readonly installationId: number;
    readonly repositories: ReadonlyArray<RepositoryInput>;
  };
  RemoveRepositories: { readonly repoIds: ReadonlyArray<number> };
  TrackPull: { readonly ref: RepoRef; readonly pull: PullRequest };
  SetFindingStatus: {
    readonly commentIds: ReadonlyArray<number>;
    readonly status: "dismissed" | "resolved" | "open";
  };
  React: {
    readonly ref: RepoRef;
    readonly commentId: number;
    readonly kind: "issue" | "review";
    readonly content: ReactionContent;
  };
  Reply: { readonly ref: RepoRef; readonly number: number; readonly body: string };
  /** `@bot remember …`: stores a team rule (write access required). */
  Remember: {
    readonly ref: RepoRef;
    readonly number: number;
    readonly rule: string;
    readonly author: string;
  };
  NotifyWorking: {
    readonly ref: RepoRef;
    readonly number: number;
    readonly body?: string;
    readonly pull?: PullRequest;
    readonly trigger?: AutoPullTrigger;
  };
}>;

export const Action = Data.taggedEnum<Action>();

export interface RouteContext {
  readonly appSlug: string;
  readonly botLogin: string;
}

/** GitHub truncates `commits` in push payloads at 20 entries. */
const PUSH_COMMIT_LIMIT = 20;

const toRepositoryInput =
  (owner: string) =>
  (repository: RepositorySummary): RepositoryInput => ({
    id: repository.id,
    owner,
    name: repository.name,
    defaultBranch: "main",
    private: repository.private,
  });

const accountType = (type: string): "User" | "Organization" =>
  type === "Organization" ? "Organization" : "User";

const enqueue = (job: Job, options: EnqueueOptions = {}) => Action.Enqueue({ job, options });

export const pullReviewDedupeKey = (repoId: number, number: number, headSha: string): string =>
  `review:${repoId}:${number}:${headSha}`;

const refOf = (
  installationId: number,
  repository: {
    readonly id: number;
    readonly name: string;
    readonly owner: { readonly login: string };
  },
): RepoRef => ({
  installationId,
  repoId: repository.id,
  owner: repository.owner.login,
  repo: repository.name,
});

/** Pure: maps a parsed command to the work it triggers. */
export const commandActions = (
  command: Command,
  ref: RepoRef,
  number: number,
  comment: { readonly id: number; readonly kind: "issue" | "review"; readonly author: string },
  helpText: string,
): ReadonlyArray<Action> => {
  const scope = { ...ref, number };
  const ack = Action.React({ ref, commentId: comment.id, kind: comment.kind, content: "eyes" });
  const working = (kind: WorkingStatusKind) =>
    Action.NotifyWorking({
      ref,
      number,
      body: renderWorkingStatus(kind),
    });
  switch (command._tag) {
    case "Review":
      return [
        ack,
        working(command.full ? "rereview_full" : "rereview"),
        enqueue({
          _tag: "ReviewPullRequest",
          ...scope,
          mode: command.full ? "full" : "incremental",
          trigger: "command",
        }),
      ];
    case "Summary":
      return [
        ack,
        working("summary"),
        enqueue({ _tag: "SummarizePullRequest", ...scope, manual: true }),
      ];
    case "ReleaseNotes":
      return [ack, working("release_notes"), enqueue({ _tag: "GenerateReleaseNotes", ...scope })];
    case "Compliance":
      return [ack, working("compliance"), enqueue({ _tag: "RunComplianceScan", ...scope })];
    case "Help":
      return [Action.Reply({ ref, number, body: helpText })];
    case "Ask":
      return [
        ack,
        working("answer"),
        enqueue({
          _tag: "AnswerQuestion",
          ...scope,
          commentId: comment.id,
          commentKind: comment.kind,
          question: command.question,
          author: comment.author,
        }),
      ];
    case "Remember":
      return command.rule === ""
        ? [
            Action.Reply({
              ref,
              number,
              body: `@${comment.author} tell me what to remember, e.g. \`remember we never log request bodies\`.`,
            }),
          ]
        : [ack, Action.Remember({ ref, number, rule: command.rule, author: comment.author })];
    case "Fix":
      return comment.kind === "review"
        ? [
            ack,
            working("review_fix"),
            enqueue({
              _tag: "ApplyReviewFix",
              ...scope,
              commentId: comment.id,
              commentKind: comment.kind,
              instruction: command.instruction,
              author: comment.author,
            }),
          ]
        : [
            Action.Reply({
              ref,
              number,
              body: `@${comment.author} reply to one of my review comments with \`fix this\` and I'll commit the fix.`,
            }),
          ];
  }
};

const isBot = (login: string, type: string, context: RouteContext) =>
  type === "Bot" || login === context.botLogin;

/** Pure: decides what to do with a webhook event. */
export const routeWebhook = (
  event: WebhookEvent,
  context: RouteContext,
  helpText: string,
): ReadonlyArray<Action> => {
  switch (event._tag) {
    case "Installation": {
      const { action, installation, repositories = [] } = event.payload;
      const owner = installation.account.login;
      switch (action) {
        case "created":
        case "new_permissions_accepted":
          return [
            Action.UpsertInstallation({
              installation: {
                id: installation.id,
                accountId: installation.account.id,
                accountLogin: owner,
                accountType: accountType(installation.account.type),
              },
              repositories: repositories.map(toRepositoryInput(owner)),
            }),
            enqueue(
              { _tag: "SyncInstallation", installationId: installation.id },
              { dedupeKey: `sync:${installation.id}` },
            ),
          ];
        case "deleted":
          return [Action.RemoveInstallation({ installationId: installation.id })];
        case "suspend":
        case "unsuspend":
          return [
            Action.SuspendInstallation({
              installationId: installation.id,
              suspended: action === "suspend",
            }),
          ];
        default:
          return [];
      }
    }
    case "InstallationRepositories": {
      const { installation, repositories_added, repositories_removed } = event.payload;
      return [
        Action.UpsertRepositories({
          installationId: installation.id,
          repositories: repositories_added.map(toRepositoryInput(installation.account.login)),
        }),
        Action.RemoveRepositories({
          repoIds: repositories_removed.map((repository) => repository.id),
        }),
        ...(repositories_added.length === 0
          ? []
          : [
              enqueue(
                { _tag: "SyncInstallation", installationId: installation.id },
                { dedupeKey: `sync:${installation.id}` },
              ),
            ]),
      ];
    }
    case "PullRequest": {
      const { action, pull_request: pull, repository, installation } = event.payload;
      const ref = refOf(installation.id, repository);
      const scope = { ...ref, number: pull.number };
      const track = Action.TrackPull({ ref, pull });
      switch (action) {
        case "opened":
        case "reopened":
        case "ready_for_review":
          return [
            track,
            Action.NotifyWorking({ ref, number: pull.number, pull, trigger: action }),
            enqueue(
              {
                _tag: "ReviewPullRequest",
                ...scope,
                mode: "auto",
                trigger: action,
                headSha: pull.head.sha,
              },
              { dedupeKey: pullReviewDedupeKey(ref.repoId, pull.number, pull.head.sha) },
            ),
            enqueue(
              { _tag: "SummarizePullRequest", ...scope, manual: false },
              { dedupeKey: `summary:${ref.repoId}:${pull.number}:${pull.head.sha}` },
            ),
          ];
        case "synchronize":
          return [
            track,
            Action.NotifyWorking({ ref, number: pull.number, pull, trigger: "synchronize" }),
            enqueue(
              {
                _tag: "ReviewPullRequest",
                ...scope,
                mode: "auto",
                trigger: "synchronize",
                headSha: pull.head.sha,
              },
              {
                dedupeKey: pullReviewDedupeKey(ref.repoId, pull.number, pull.head.sha),
                // Wait so a burst of pushes ends in one review of the last commit.
                delay: PUSH_REVIEW_DELAY,
              },
            ),
          ];
        case "closed":
          return pull.merged
            ? [
                track,
                enqueue(
                  { _tag: "ExtractMemories", ...scope },
                  { dedupeKey: `memories:${ref.repoId}:${pull.number}`, once: true },
                ),
              ]
            : [track];
        default:
          return [track];
      }
    }
    case "IssueComment": {
      const { action, issue, comment, repository, installation } = event.payload;
      if (issue.pull_request === undefined) {
        return [];
      }
      const ref = refOf(installation.id, repository);
      if (
        action === "edited" &&
        hasMarker("review", comment.body) &&
        hasCheckedRereviewBox(comment.body)
      ) {
        return [
          Action.NotifyWorking({
            ref,
            number: issue.number,
            body: renderWorkingStatus("rereview_full"),
          }),
          enqueue({
            _tag: "ReviewPullRequest",
            ...ref,
            number: issue.number,
            mode: "full",
            trigger: "command",
          }),
        ];
      }
      if (action !== "created" || isBot(comment.user.login, comment.user.type, context)) {
        return [];
      }
      return Option.match(parseCommand(comment.body, context.appSlug), {
        onNone: () => [],
        onSome: (command) =>
          commandActions(
            command,
            ref,
            issue.number,
            { id: comment.id, kind: "issue", author: comment.user.login },
            helpText,
          ),
      });
    }
    case "PullRequestReview": {
      const { action, review, pull_request, repository, installation } = event.payload;
      if (
        action !== "edited" ||
        review.body === null ||
        !hasMarker("review", review.body) ||
        !hasCheckedRereviewBox(review.body)
      ) {
        return [];
      }
      const ref = refOf(installation.id, repository);
      return [
        Action.NotifyWorking({
          ref,
          number: pull_request.number,
          body: renderWorkingStatus("rereview_full"),
        }),
        enqueue({
          _tag: "ReviewPullRequest",
          ...ref,
          number: pull_request.number,
          mode: "full",
          trigger: "command",
        }),
      ];
    }
    case "ReviewComment": {
      const { action, comment, pull_request, repository, installation } = event.payload;
      const author = comment.user;
      if (action !== "created" || author === null || isBot(author.login, author.type, context)) {
        return [];
      }
      const ref = refOf(installation.id, repository);
      return Option.match(parseCommand(comment.body, context.appSlug), {
        onNone: () => {
          const text = comment.body.trim();
          return comment.in_reply_to_id === undefined || text === ""
            ? []
            : [
                enqueue({
                  _tag: "AnswerQuestion",
                  ...ref,
                  number: pull_request.number,
                  commentId: comment.id,
                  commentKind: "review",
                  question: text,
                  author: author.login,
                  followUp: true,
                }),
              ];
        },
        onSome: (command) =>
          commandActions(
            command,
            ref,
            pull_request.number,
            { id: comment.id, kind: "review", author: author.login },
            helpText,
          ),
      });
    }
    case "ReviewThread": {
      const { action, thread, pull_request, repository, installation } = event.payload;
      const commentIds = thread.comments.map((comment) => comment.id);
      if (action === "resolved") {
        const ref = refOf(installation.id, repository);
        const rootId = commentIds[0];
        const rootUser = thread.comments[0]?.user;
        // A thread a person started is an issue the review missed: learn from it alone.
        const humanRoot = rootUser !== undefined && rootUser !== null && rootUser.type !== "Bot";
        return [
          Action.SetFindingStatus({ commentIds, status: "resolved" }),
          ...((commentIds.length >= 2 || humanRoot) && rootId !== undefined
            ? [
                enqueue(
                  {
                    _tag: "ExtractMemories",
                    ...ref,
                    number: pull_request.number,
                    threadCommentIds: commentIds,
                  },
                  { dedupeKey: `memories-thread:${ref.repoId}:${pull_request.number}:${rootId}` },
                ),
              ]
            : []),
        ];
      }
      return action === "unresolved"
        ? [Action.SetFindingStatus({ commentIds, status: "open" })]
        : [];
    }
    case "WorkflowRun": {
      const { action, workflow_run: run, repository, installation } = event.payload;
      const [pull] = run.pull_requests;
      if (action !== "completed" || pull === undefined) {
        return [];
      }
      const ref = refOf(installation.id, repository);
      if (run.conclusion === "failure") {
        return [
          enqueue(
            {
              _tag: "FixCi",
              ...ref,
              number: pull.number,
              runId: run.id,
              headSha: run.head_sha,
              headBranch: pull.head.ref,
            },
            { dedupeKey: `fixci:${run.id}:${run.run_attempt}`, once: true },
          ),
        ];
      }
      return run.conclusion === "success"
        ? [
            enqueue(
              {
                _tag: "ReviewPullRequest",
                ...ref,
                number: pull.number,
                mode: "auto",
                trigger: "workflow",
                headSha: pull.head.sha,
              },
              { dedupeKey: `review-workflow:${ref.repoId}:${pull.number}:${pull.head.sha}` },
            ),
          ]
        : [];
    }
    case "Push": {
      const { ref: gitRef, after, deleted, repository, commits, installation } = event.payload;
      if (deleted || gitRef !== `refs/heads/${repository.default_branch}`) {
        return [];
      }
      const owner =
        repository.owner.login ?? repository.owner.name ?? repository.full_name.split("/")[0] ?? "";
      const changed = [
        ...new Set(commits.flatMap((commit) => [...commit.added, ...commit.modified])),
      ];
      const removed = [...new Set(commits.flatMap((commit) => commit.removed))];
      const incremental = commits.length > 0 && commits.length < PUSH_COMMIT_LIMIT;
      return [
        enqueue(
          {
            _tag: "IndexRepository",
            installationId: installation.id,
            repoId: repository.id,
            owner,
            repo: repository.name,
            sha: after,
            ...(incremental ? { changedPaths: changed, removedPaths: removed } : {}),
          },
          { dedupeKey: `index:${repository.id}:${after}` },
        ),
      ];
    }
  }
};
