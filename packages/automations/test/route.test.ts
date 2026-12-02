import { describe, expect, test } from "bun:test";
import { defaultRepoConfig, type RepoConfig } from "@cucabot/config";
import { GitHubError, hasMarker, type PullRequest, type WebhookEvent } from "@cucabot/github";
import { Effect, Option } from "effect";
import {
  clearStatusComment,
  isoWeek,
  planPrStatus,
  renderWorkingStatus,
  routeWebhook,
  shouldAutoReview,
  STATUS_MARKER,
  type StatusClient,
  upsertStatusComment,
} from "../src/index.ts";

const context = { appSlug: "cucabot", botLogin: "cucabot[bot]" };
const repository = {
  id: 10,
  name: "app",
  full_name: "acme/app",
  owner: { login: "acme" },
  default_branch: "main",
  private: true,
};
const user = { login: "ada", id: 1, type: "User" };

const pull = {
  number: 7,
  title: "Add login",
  body: null,
  state: "open",
  draft: false,
  merged: false,
  merged_at: null,
  closed_at: null,
  created_at: "2026-12-01T00:00:00Z",
  html_url: "https://github.com/acme/app/pull/7",
  user,
  labels: [],
  head: { sha: "abc", ref: "feature", repo: { id: 10, full_name: "acme/app" } },
  base: { sha: "def", ref: "main", repo: { id: 10, full_name: "acme/app" } },
  additions: 1,
  deletions: 0,
  changed_files: 1,
} satisfies PullRequest;

const tags = (event: WebhookEvent) =>
  routeWebhook(event, context, "help").map((action) => action._tag);

const jobs = (event: WebhookEvent) =>
  routeWebhook(event, context, "help").flatMap((action) =>
    action._tag === "Enqueue" ? [action.job._tag] : [],
  );

describe("routeWebhook", () => {
  test("opened PRs are tracked, immediately acknowledged before enqueueing review and summary", () => {
    const event: WebhookEvent = {
      _tag: "PullRequest",
      payload: {
        action: "opened",
        number: 7,
        pull_request: pull,
        repository,
        installation: { id: 1 },
        sender: user,
      },
    };
    expect(tags(event)).toEqual(["TrackPull", "NotifyWorking", "Enqueue", "Enqueue"]);
    expect(jobs(event)).toEqual(["ReviewPullRequest", "SummarizePullRequest"]);
  });

  test("synchronize PRs post working status before enqueueing review", () => {
    const actions = routeWebhook(
      {
        _tag: "PullRequest",
        payload: {
          action: "synchronize",
          number: 7,
          pull_request: { ...pull, head: { ...pull.head, sha: "abcdef123456" } },
          repository,
          installation: { id: 1 },
          sender: user,
        },
      },
      context,
      "help",
    );
    expect(actions.map((action) => action._tag)).toEqual(["TrackPull", "NotifyWorking", "Enqueue"]);
    const notify = actions[1];
    expect(notify?._tag === "NotifyWorking" && notify.trigger).toBe("synchronize");
    expect(notify?._tag === "NotifyWorking" && notify.pull?.head.sha).toBe("abcdef123456");
  });

  test("merged PRs trigger memory extraction", () => {
    const event: WebhookEvent = {
      _tag: "PullRequest",
      payload: {
        action: "closed",
        number: 7,
        pull_request: { ...pull, state: "closed", merged: true },
        repository,
        installation: { id: 1 },
        sender: user,
      },
    };
    expect(jobs(event)).toEqual(["ExtractMemories"]);
  });

  test("commands in PR comments acknowledge immediately before enqueueing work", () => {
    const event: WebhookEvent = {
      _tag: "IssueComment",
      payload: {
        action: "created",
        issue: { number: 7, pull_request: { url: "x" } },
        comment: { id: 99, body: "@cucabot full review", user },
        repository,
        installation: { id: 1 },
      },
    };
    const actions = routeWebhook(event, context, "help");
    expect(actions.map((action) => action._tag)).toEqual(["React", "NotifyWorking", "Enqueue"]);
    const [, notify, enqueue] = actions;
    expect(
      enqueue?._tag === "Enqueue" && enqueue.job._tag === "ReviewPullRequest" && enqueue.job.mode,
    ).toBe("full");
    expect(notify?._tag === "NotifyWorking" && notify.body).toContain("@ada");
  });

  test("checked re-review checkbox posts working status before enqueueing full review", () => {
    const actions = routeWebhook(
      {
        _tag: "PullRequestReview",
        payload: {
          action: "edited",
          review: { id: 11, body: "<!-- cucabot:review -->\n- [x] 🔁 re-review this PR", user },
          pull_request: { number: 7 },
          repository,
          installation: { id: 1 },
        },
      },
      context,
      "help",
    );
    expect(actions.map((action) => action._tag)).toEqual(["NotifyWorking", "Enqueue"]);
  });

  test("bot comments and plain comments are ignored", () => {
    const base = {
      action: "created",
      issue: { number: 7, pull_request: { url: "x" } },
      repository,
      installation: { id: 1 },
    };
    expect(
      tags({
        _tag: "IssueComment",
        payload: {
          ...base,
          comment: {
            id: 1,
            body: "@cucabot review",
            user: { login: "cucabot[bot]", id: 2, type: "Bot" },
          },
        },
      }),
    ).toEqual([]);
    expect(
      tags({ _tag: "IssueComment", payload: { ...base, comment: { id: 1, body: "lgtm", user } } }),
    ).toEqual([]);
  });

  test("resolved threads dismiss findings and extract memories when replied to", () => {
    const single = routeWebhook(
      {
        _tag: "ReviewThread",
        payload: {
          action: "resolved",
          thread: { comments: [{ id: 5 }] },
          pull_request: { number: 7 },
          repository,
          installation: { id: 1 },
        },
      },
      context,
      "help",
    );
    expect(single).toEqual([{ _tag: "SetFindingStatus", commentIds: [5], status: "dismissed" }]);

    const replied = routeWebhook(
      {
        _tag: "ReviewThread",
        payload: {
          action: "resolved",
          thread: { comments: [{ id: 5 }, { id: 6 }] },
          pull_request: { number: 7 },
          repository,
          installation: { id: 1 },
        },
      },
      context,
      "help",
    );
    expect(replied.map((action) => action._tag)).toEqual(["SetFindingStatus", "Enqueue"]);
    const [, memoryEnqueue] = replied;
    expect(
      memoryEnqueue?._tag === "Enqueue" &&
        memoryEnqueue.job._tag === "ExtractMemories" &&
        memoryEnqueue.job.threadCommentIds,
    ).toEqual([5, 6]);
  });

  test("review comment replies enqueue follow-up answers without requiring @mention", () => {
    const actions = routeWebhook(
      {
        _tag: "ReviewComment",
        payload: {
          action: "created",
          comment: {
            id: 42,
            body: "Why is this a problem in CLI scripts?",
            path: "packages/cli/src/git.ts",
            line: 10,
            original_line: 10,
            diff_hunk: "@@ -1,3 +1,3 @@",
            commit_id: "abc",
            user,
            in_reply_to_id: 40,
            created_at: "2026-12-01T00:00:00Z",
            html_url: "https://github.com/acme/app/pull/7#discussion_r42",
          },
          pull_request: { number: 7 },
          repository,
          installation: { id: 1 },
        },
      },
      context,
      "help",
    );
    expect(actions.map((action) => action._tag)).toEqual(["Enqueue"]);
    const [enqueue] = actions;
    expect(
      enqueue?._tag === "Enqueue" && enqueue.job._tag === "AnswerQuestion" && enqueue.job.followUp,
    ).toBe(true);
  });

  test("failed workflow runs on PRs enqueue the CI fixer", () => {
    const event: WebhookEvent = {
      _tag: "WorkflowRun",
      payload: {
        action: "completed",
        workflow_run: {
          id: 3,
          name: "ci",
          head_sha: "abc",
          head_branch: "feature",
          status: "completed",
          conclusion: "failure",
          event: "pull_request",
          html_url: "x",
          run_attempt: 1,
          pull_requests: [
            { number: 7, head: { ref: "feature", sha: "abc" }, base: { ref: "main" } },
          ],
        },
        repository,
        installation: { id: 1 },
      },
    };
    expect(jobs(event)).toEqual(["FixCi"]);
  });

  test("pushes to the default branch index incrementally", () => {
    const actions = routeWebhook(
      {
        _tag: "Push",
        payload: {
          ref: "refs/heads/main",
          before: "a",
          after: "b",
          deleted: false,
          repository: {
            id: 10,
            name: "app",
            full_name: "acme/app",
            default_branch: "main",
            owner: { login: "acme" },
          },
          commits: [{ added: ["src/a.ts"], removed: ["src/old.ts"], modified: ["src/b.ts"] }],
          installation: { id: 1 },
        },
      },
      context,
      "help",
    );
    const [action] = actions;
    expect(action?._tag === "Enqueue" && action.job).toMatchObject({
      _tag: "IndexRepository",
      changedPaths: ["src/a.ts", "src/b.ts"],
      removedPaths: ["src/old.ts"],
    });
  });
});

const config = (reviews: Partial<RepoConfig["reviews"]>): RepoConfig => ({
  ...defaultRepoConfig,
  reviews: { ...defaultRepoConfig.reviews, ...reviews },
});

describe("automation helpers", () => {
  test("shouldAutoReview honours auto, onPush and afterWorkflow", () => {
    expect(shouldAutoReview("opened", config({}))).toBe(true);
    expect(shouldAutoReview("synchronize", config({ onPush: false }))).toBe(false);
    expect(shouldAutoReview("opened", config({ auto: false }))).toBe(false);
    expect(shouldAutoReview("opened", config({ afterWorkflow: true }))).toBe(false);
    expect(shouldAutoReview("workflow", config({ afterWorkflow: true }))).toBe(true);
    expect(shouldAutoReview("command", config({ auto: false }))).toBe(true);
  });

  test("isoWeek labels", () => {
    expect(isoWeek(Date.UTC(2026, 11, 1))).toBe("2026-W49");
    expect(isoWeek(Date.UTC(2021, 0, 3))).toBe("2020-W53");
  });

  test("planPrStatus coordinates ownership and eligibility across review and summary", () => {
    const opened = planPrStatus(pull, "opened", defaultRepoConfig);
    expect(opened.owner).toBe("review");
    expect(Option.getOrNull(opened.workingBody)).toContain(
      "reviewing `abc` and generating a summary",
    );

    const draft = planPrStatus({ ...pull, draft: true }, "opened", defaultRepoConfig);
    expect(draft.willReview).toBe(false);
    expect(draft.willSummarize).toBe(true);
    expect(draft.owner).toBe("summary");
    expect(Option.getOrNull(draft.workingBody)).toContain("generating a summary `abc`");

    const draftNoSummary = planPrStatus({ ...pull, draft: true }, "opened", {
      ...defaultRepoConfig,
      summary: { ...defaultRepoConfig.summary, auto: false },
    });
    expect(draftNoSummary.owner).toBe("none");
    expect(Option.isNone(draftNoSummary.workingBody)).toBe(true);

    const sync = planPrStatus(pull, "synchronize", defaultRepoConfig);
    expect(sync.owner).toBe("review");
    expect(Option.getOrNull(sync.workingBody)).toContain("latest changes `abc`");

    const syncDisabled = planPrStatus(pull, "synchronize", config({ onPush: false }));
    expect(syncDisabled.owner).toBe("none");
    expect(Option.isNone(syncDisabled.workingBody)).toBe(true);

    const reopened = planPrStatus(pull, "reopened", defaultRepoConfig);
    expect(reopened.owner).toBe("review");

    const ready = planPrStatus(pull, "ready_for_review", config({ auto: false }));
    expect(ready.willReview).toBe(false);
    expect(ready.willSummarize).toBe(true);
    expect(ready.owner).toBe("summary");

    const afterWorkflow = planPrStatus(pull, "opened", config({ afterWorkflow: true }));
    expect(afterWorkflow.willReview).toBe(false);
    expect(afterWorkflow.owner).toBe("summary");
  });

  test("status comment only updates and deletes comments authored by this bot", async () => {
    const botUser = { login: "cucabot[bot]", id: 2, type: "Bot" };
    const comments: Array<{
      id: number;
      body: string;
      user: { login: string; id: number; type: string } | null;
      created_at: string;
      html_url: string;
    }> = [
      {
        id: 1,
        body: "<!-- cucabot:status -->\nspoofed by human",
        user,
        created_at: "2026-12-01T00:00:00Z",
        html_url: "https://example.com/1",
      },
    ];
    let nextId = 100;
    const client: StatusClient = {
      listIssueComments: () => Effect.succeed([...comments]),
      createIssueComment: (_coords, _number, body) =>
        Effect.sync(() => {
          const id = nextId++;
          const html_url = `https://example.com/${id}`;
          comments.push({ id, body, user: botUser, created_at: "2026-12-01T00:00:00Z", html_url });
          return { id, html_url };
        }),
      updateIssueComment: (_coords, id, body) =>
        Effect.sync(() => {
          const item = comments.find((entry) => entry.id === id);
          if (item !== undefined) {
            item.body = body;
          }
          return { id, html_url: `https://example.com/${id}` };
        }),
      deleteIssueComment: (_coords, id) =>
        Effect.sync(() => {
          const index = comments.findIndex((entry) => entry.id === id);
          if (index >= 0) {
            comments.splice(index, 1);
          }
        }),
    };
    const coords = { owner: "acme", repo: "app" };

    await Effect.runPromise(
      upsertStatusComment(
        client,
        coords,
        7,
        renderWorkingStatus({ kind: "pr_open", headSha: "1111111" }),
        botUser.login,
      ),
    );
    expect(comments).toHaveLength(2);
    expect(comments[0]?.body).toContain("spoofed by human");
    expect(hasMarker(STATUS_MARKER, comments[1]?.body ?? "")).toBe(true);
    expect(comments[1]?.body).toContain("`1111111`");

    await Effect.runPromise(
      upsertStatusComment(
        client,
        coords,
        7,
        renderWorkingStatus({ kind: "pr_sync", headSha: "2222222" }),
        botUser.login,
      ),
    );
    expect(comments).toHaveLength(2);
    expect(comments[1]?.body).toContain("`2222222`");

    await Effect.runPromise(clearStatusComment(client, coords, 7, botUser.login));
    expect(comments).toHaveLength(1);
    expect(comments[0]?.id).toBe(1);
  });

  test("upsertStatusComment falls back to creating a new comment if update returns 404", async () => {
    const botUser = { login: "cucabot[bot]", id: 2, type: "Bot" };
    let createdBody: string | undefined;
    const client: StatusClient = {
      listIssueComments: () =>
        Effect.succeed([
          {
            id: 50,
            body: renderWorkingStatus({ kind: "pr_open", headSha: "1111111" }),
            user: botUser,
            created_at: "2026-12-01T00:00:00Z",
            html_url: "https://example.com/50",
          },
        ]),
      updateIssueComment: () =>
        Effect.fail(
          new GitHubError({
            method: "PATCH",
            path: "/repos/acme/app/issues/comments/50",
            status: 404,
            message: "Not Found",
          }),
        ),
      createIssueComment: (_coords, _number, body) =>
        Effect.sync(() => {
          createdBody = body;
          return { id: 51, html_url: "https://example.com/51" };
        }),
      deleteIssueComment: () => Effect.void,
    };

    const result = await Effect.runPromise(
      upsertStatusComment(
        client,
        { owner: "acme", repo: "app" },
        7,
        renderWorkingStatus({ kind: "pr_sync", headSha: "2222222" }),
        botUser.login,
      ),
    );
    expect(result.id).toBe(51);
    expect(createdBody).toContain("`2222222`");
  });
});
