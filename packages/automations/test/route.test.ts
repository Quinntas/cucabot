import { describe, expect, test } from "bun:test";
import { AppConfig, defaultRepoConfig, type RepoConfig } from "@cucabot/config";
import {
  GitHubApp,
  GitHubError,
  hasMarker,
  makeGitHubClient,
  type PullRequest,
  type WebhookEvent,
  withMarker,
} from "@cucabot/github";
import {
  type EnqueueOptions,
  type Job,
  type JobOf,
  JobQueue,
  type SupersededReview,
} from "@cucabot/jobs";
import { ReviewStore } from "@cucabot/review";
import { Tenancy } from "@cucabot/tenancy";
import { Effect, Layer, Option, Redacted } from "effect";
import { createHmac } from "node:crypto";
import { cleanupReview } from "../src/cleanupReview.ts";
import {
  Automations,
  clearStatusComment,
  commandActions,
  isoWeek,
  planPrStatus,
  PUSH_REVIEW_DELAY,
  rememberedRule,
  renderStatusNotice,
  renderWorkingStatus,
  reviewOwnsStatus,
  routeWebhook,
  shouldAutoReview,
  STATUS_MARKER,
  type StatusClient,
  updateReviewStatus,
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

const unexpectedRequest = () => Effect.die("Unexpected GitHub request");

test("merge cleanup retries comment lookup and finds checks whose creation response was lost", async () => {
  const ref = { installationId: 1, repoId: 10, owner: "acme", repo: "app", number: 7 };
  const botUser = { login: context.botLogin, id: 2, type: "Bot" };
  const working = renderWorkingStatus("rereview_full");
  const comments = [
    withMarker("review-status", withMarker("review-status:owned", working)),
    renderWorkingStatus("summary"),
    withMarker("review-status", withMarker("review-status:other", working)),
  ];
  const deleted: number[] = [];
  const completed = new Set([778]);
  let lookupAttempts = 0;
  const client = {
    ...makeGitHubClient({
      request: unexpectedRequest,
      json: unexpectedRequest,
      text: unexpectedRequest,
      noContent: unexpectedRequest,
      paginate: unexpectedRequest,
    }),
    listIssueComments: () =>
      Effect.gen(function* () {
        lookupAttempts += 1;
        if (lookupAttempts === 1) {
          return yield* new GitHubError({
            method: "GET",
            path: "/repos/acme/app/issues/7/comments",
            status: 503,
            message: "Temporarily unavailable",
          });
        }
        return comments.map((body, id) => ({
          id,
          body,
          user: botUser,
          created_at: pull.created_at,
          html_url: `https://example.com/${id}`,
        }));
      }),
    deleteIssueComment: (_coordinates: unknown, id: number) =>
      Effect.sync(() => {
        deleted.push(id);
      }),
    listInProgressChecks: () =>
      Effect.sync(() =>
        [
          { id: 777, external_id: "owned-check" },
          { id: 778, external_id: "completed-check" },
          { id: 779, external_id: "another-job" },
        ].filter((check) => !completed.has(check.id)),
      ),
    updateCheckRun: (
      ...[, id, input]: Parameters<ReturnType<typeof makeGitHubClient>["updateCheckRun"]>
    ) =>
      Effect.sync(() => {
        expect(id).toBe(777);
        expect(input).toMatchObject({ status: "completed", conclusion: "cancelled" });
        completed.add(id);
      }),
  };
  const layer = Layer.mock(JobQueue, {
    reviewArtifactsForClosure: () =>
      Effect.succeed([
        {
          cancelled: true,
          payload: {
            _tag: "ReviewPullRequest",
            ...ref,
            mode: "full",
            trigger: "command",
            statusKey: "owned",
          },
        },
        {
          cancelled: false,
          payload: {
            _tag: "ReviewPullRequest",
            ...ref,
            mode: "full",
            trigger: "command",
            statusKey: "other",
            reviewChecks: [
              { externalId: "owned-check", headSha: "abc" },
              { externalId: "completed-check", headSha: "abc" },
            ],
          },
        },
      ]),
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      const queue = yield* JobQueue;
      const cleanup = cleanupReview(
        queue,
        { _tag: "CleanupReview", ...ref },
        client,
        context.botLogin,
      );
      expect((yield* Effect.result(cleanup))._tag).toBe("Failure");
      expect(completed).toEqual(new Set([778, 777]));
      yield* cleanup;
      expect(deleted).toEqual([0]);
    }).pipe(Effect.provide(layer)),
  );
});

test("webhook acknowledgments are cleaned up when dedupe or a racing merge rejects their review", async () => {
  const botUser = { login: context.botLogin, id: 2, type: "Bot" };
  const coordinates = { owner: "acme", repo: "app" };
  const comments = new Map<number, string>();
  let nextId = 100;
  let configUnavailable = false;
  let mergeAfterPost = false;
  let merged = false;
  let deleteUnavailable = false;
  const pendingCleanup: Array<JobOf<"CleanupReview">> = [];
  const date = new Date(pull.created_at);
  const secret = "test-webhook";
  const client = {
    ...makeGitHubClient({
      request: unexpectedRequest,
      json: unexpectedRequest,
      text: unexpectedRequest,
      noContent: unexpectedRequest,
      paginate: unexpectedRequest,
    }),
    getPull: () => Effect.sync(() => (merged ? { ...pull, merged: true } : pull)),
    getFileContent: () =>
      configUnavailable
        ? Effect.fail(
            new GitHubError({
              method: "GET",
              path: "/repos/acme/app/contents/.cucabot.json",
              status: 503,
              message: "Temporarily unavailable",
            }),
          )
        : Effect.succeed(Option.none()),
    listIssueComments: () =>
      Effect.sync(() =>
        [...comments].map(([id, body]) => ({
          id,
          body,
          user: botUser,
          created_at: pull.created_at,
          html_url: `https://example.com/${id}`,
        })),
      ),
    createIssueComment: (_coordinates: typeof coordinates, _number: number, body: string) =>
      Effect.sync(() => {
        const id = nextId++;
        comments.set(id, body);
        return { id, html_url: `https://example.com/${id}` };
      }),
    deleteIssueComment: (_coordinates: typeof coordinates, id: number) =>
      Effect.gen(function* () {
        if (deleteUnavailable) {
          return yield* new GitHubError({
            method: "DELETE",
            path: "/repos/acme/app/issues/comments/102",
            status: 503,
            message: "Temporarily unavailable",
          });
        }
        comments.delete(id);
      }),
  };
  let runningStatusKey: string | undefined;
  const unverified: Array<{ statusKey: string | null | undefined; dedupeKey: string | undefined }> =
    [];
  const enqueue = (job: Job, options?: EnqueueOptions) =>
    Effect.sync(() => {
      if (job._tag === "CleanupReview") {
        pendingCleanup.push(job);
        return true;
      }
      if (merged && job._tag === "ReviewPullRequest") return false;
      if (job._tag === "ReviewPullRequest" && job.needsEligibilityCheck) {
        unverified.push({ statusKey: job.statusKey, dedupeKey: options?.dedupeKey });
        return true;
      }
      if (job._tag !== "ReviewPullRequest" || runningStatusKey !== undefined) {
        return false;
      }
      runningStatusKey = job.statusKey ?? undefined;
      return true;
    });
  const layer = Automations.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        AppConfig.layerFrom({
          role: "all",
          port: 0,
          publicUrl: "http://localhost",
          trustedOrigins: [],
          databaseUrl: Redacted.make(""),
          authSecret: Redacted.make(""),
          encryptionKey: Redacted.make(""),
          cacheDir: "",
          google: Option.none(),
          fallbackModel: Option.none(),
          github: {
            appId: "1",
            appSlug: context.appSlug,
            privateKey: Redacted.make(""),
            webhookSecret: Redacted.make(secret),
            clientId: "",
            clientSecret: Redacted.make(""),
            apiUrl: "https://api.github.com",
          },
          worker: { concurrency: 1, pollIntervalMillis: 1 },
        }),
        Layer.mock(GitHubApp, {
          app: client,
          forInstallation: () => client,
          forUser: () => client,
        }),
        Layer.mock(Tenancy, {
          isRepositoryEnabled: () => Effect.succeed(true),
          effectiveSettings: () =>
            Effect.succeed({ defaults: { summary: { auto: false }, reviews: { onPush: true } } }),
        }),
        Layer.mock(ReviewStore, {
          upsertPull: (installationId, repoId, requestPull) =>
            Effect.succeed({
              installationId,
              repoId,
              number: requestPull.number,
              title: requestPull.title,
              author: requestPull.user.login,
              state: requestPull.state,
              draft: requestPull.draft,
              headSha: requestPull.head.sha,
              headRef: requestPull.head.ref,
              baseRef: requestPull.base.ref,
              additions: 1,
              deletions: 0,
              jiraKey: null,
              openedAt: date,
              firstReviewAt: null,
              mergedAt: null,
              closedAt: null,
              lastReviewedSha: null,
              summaryCommentId: null,
              updatedAt: date,
            }),
        }),
        Layer.mock(JobQueue, {
          isPullClosed: () => Effect.sync(() => merged),
          withReviewLock: (_scope, effect) =>
            effect.pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  if (mergeAfterPost) merged = true;
                }),
              ),
            ),
          enqueue,
          replaceReviews: (job, options) =>
            enqueue(job, options).pipe(Effect.map((inserted) => ({ inserted, superseded: [] }))),
        }),
      ),
    ),
  );
  const body = JSON.stringify({
    action: "synchronize",
    number: 7,
    pull_request: pull,
    repository,
    installation: { id: 1 },
    sender: user,
  });
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  await Effect.runPromise(
    Effect.gen(function* () {
      const automations = yield* Automations;
      yield* automations.ingest({ event: "pull_request", deliveryId: "first", body, signature });
      expect(comments.size).toBe(1);
      expect(runningStatusKey).toBeDefined();
      yield* clearStatusComment(client, coordinates, pull.number, botUser.login, runningStatusKey);
      expect(comments.size).toBe(0);
      yield* automations.ingest({
        event: "pull_request",
        deliveryId: "duplicate",
        body,
        signature,
      });
      expect(nextId).toBe(102);
      expect(comments.size).toBe(0);
      configUnavailable = true;
      yield* automations.ingest({ event: "pull_request", deliveryId: "retry", body, signature });
      expect(unverified).toEqual([
        { statusKey: null, dedupeKey: "review:10:7:abc:unverified:synchronize" },
      ]);
      expect(comments.size).toBe(0);
      configUnavailable = false;
      mergeAfterPost = true;
      deleteUnavailable = true;
      yield* automations.ingest({ event: "pull_request", deliveryId: "racing", body, signature });
      expect(comments.size).toBe(1);
      expect(pendingCleanup).toHaveLength(1);
      expect(pendingCleanup[0]?.orphanedStatusKey).toBeDefined();
      yield* automations.ingest({ event: "pull_request", deliveryId: "merged", body, signature });
      expect(nextId).toBe(103);
    }).pipe(Effect.provide(layer)),
  );
});

test("a push that cancels earlier reviews says so in its status comment", async () => {
  const botUser = { login: context.botLogin, id: 2, type: "Bot" };
  const comments = new Map<number, string>();
  let nextId = 100;
  let superseded: ReadonlyArray<SupersededReview> = [];
  const replaced: Array<{ job: Job; options: EnqueueOptions | undefined }> = [];
  const secret = "test-webhook";
  const date = new Date(pull.created_at);
  const pushed = { ...pull, head: { ...pull.head, sha: "ccc4444555566667777" } };
  const client = {
    ...makeGitHubClient({
      request: unexpectedRequest,
      json: unexpectedRequest,
      text: unexpectedRequest,
      noContent: unexpectedRequest,
      paginate: unexpectedRequest,
    }),
    getPull: () => Effect.succeed(pushed),
    getFileContent: () => Effect.succeed(Option.none()),
    listIssueComments: () =>
      Effect.sync(() =>
        [...comments].map(([id, body]) => ({
          id,
          body,
          user: botUser,
          created_at: pull.created_at,
          html_url: `https://example.com/${id}`,
        })),
      ),
    createIssueComment: (_coordinates: unknown, _number: number, body: string) =>
      Effect.sync(() => {
        const id = nextId++;
        comments.set(id, body);
        return { id, html_url: `https://example.com/${id}` };
      }),
    updateIssueComment: (_coordinates: unknown, id: number, body: string) =>
      Effect.sync(() => {
        comments.set(id, body);
        return { id, html_url: `https://example.com/${id}` };
      }),
  };
  const layer = Automations.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        AppConfig.layerFrom({
          role: "all",
          port: 0,
          publicUrl: "http://localhost",
          trustedOrigins: [],
          databaseUrl: Redacted.make(""),
          authSecret: Redacted.make(""),
          encryptionKey: Redacted.make(""),
          cacheDir: "",
          google: Option.none(),
          fallbackModel: Option.none(),
          github: {
            appId: "1",
            appSlug: context.appSlug,
            privateKey: Redacted.make(""),
            webhookSecret: Redacted.make(secret),
            clientId: "",
            clientSecret: Redacted.make(""),
            apiUrl: "https://api.github.com",
          },
          worker: { concurrency: 1, pollIntervalMillis: 1 },
        }),
        Layer.mock(GitHubApp, {
          app: client,
          forInstallation: () => client,
          forUser: () => client,
        }),
        Layer.mock(Tenancy, {
          isRepositoryEnabled: () => Effect.succeed(true),
          effectiveSettings: () =>
            Effect.succeed({ defaults: { summary: { auto: false }, reviews: { onPush: true } } }),
        }),
        Layer.mock(ReviewStore, {
          upsertPull: (installationId, repoId, requestPull) =>
            Effect.succeed({
              installationId,
              repoId,
              number: requestPull.number,
              title: requestPull.title,
              author: requestPull.user.login,
              state: requestPull.state,
              draft: requestPull.draft,
              headSha: requestPull.head.sha,
              headRef: requestPull.head.ref,
              baseRef: requestPull.base.ref,
              additions: 1,
              deletions: 0,
              jiraKey: null,
              openedAt: date,
              firstReviewAt: null,
              mergedAt: null,
              closedAt: null,
              lastReviewedSha: null,
              summaryCommentId: null,
              updatedAt: date,
            }),
        }),
        Layer.mock(JobQueue, {
          isPullClosed: () => Effect.succeed(false),
          withReviewLock: (_scope, effect) => effect,
          replaceReviews: (job, options) =>
            Effect.sync(() => {
              replaced.push({ job, options });
              return { inserted: true, superseded };
            }),
        }),
      ),
    ),
  );
  const body = JSON.stringify({
    action: "synchronize",
    number: 7,
    pull_request: pushed,
    repository,
    installation: { id: 1 },
    sender: user,
  });
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  const latestComment = () => [...comments.values()].at(-1) ?? "";
  await Effect.runPromise(
    Effect.gen(function* () {
      const automations = yield* Automations;
      yield* automations.ingest({ event: "pull_request", deliveryId: "1", body, signature });
      expect(replaced[0]?.options?.delay).toBe(PUSH_REVIEW_DELAY);
      expect(latestComment()).toContain("🔄 New commits pushed — re-reviewing in about 30 seconds");

      superseded = [
        { id: 1, headSha: "aaa1111222233334444", running: false },
        { id: 2, headSha: "bbb2222333344445555", running: true },
      ];
      yield* automations.ingest({ event: "pull_request", deliveryId: "2", body, signature });
      expect(latestComment()).toContain(
        "⏹️ New commits pushed — stopped the in-progress review of `bbb2222`. Re-reviewing `ccc4444` in about 30 seconds.",
      );
      expect(hasMarker(STATUS_MARKER, latestComment())).toBe(true);

      superseded = [{ id: 3, headSha: "bbb2222333344445555", running: false }];
      yield* automations.ingest({ event: "pull_request", deliveryId: "3", body, signature });
      expect(latestComment()).toContain(
        "🔄 More commits pushed — restarted the wait. Re-reviewing `ccc4444` in about 30 seconds.",
      );
      // Each delivery's comment keeps the key that lets its own job clear it.
      const keys = replaced.map(({ job }) => job._tag === "ReviewPullRequest" && job.statusKey);
      for (const [index, key] of keys.entries()) {
        expect(typeof key).toBe("string");
        expect([...comments.values()][index]).toContain(encodeURIComponent(String(key)));
      }
    }).pipe(Effect.provide(layer)),
  );
});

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
    const reviewAction = routeWebhook(event, context, "help")[2];
    expect(
      reviewAction?._tag === "Enqueue" &&
        reviewAction.job._tag === "ReviewPullRequest" &&
        reviewAction.job.headSha,
    ).toBe("abc");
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
    const enqueue = actions[2];
    expect(notify?._tag === "NotifyWorking" && notify.trigger).toBe("synchronize");
    expect(notify?._tag === "NotifyWorking" && notify.pull?.head.sha).toBe("abcdef123456");
    expect(
      enqueue?._tag === "Enqueue" &&
        enqueue.job._tag === "ReviewPullRequest" &&
        enqueue.job.headSha,
    ).toBe("abcdef123456");
    expect(enqueue?._tag === "Enqueue" && enqueue.options.delay).toBe(PUSH_REVIEW_DELAY);
    const readyPull = { ...pull, head: { ...pull.head, sha: "abcdef123456" } };
    const reviewKeyFor = (action: "opened" | "ready_for_review") => {
      const review = routeWebhook(
        {
          _tag: "PullRequest",
          payload: {
            action,
            number: 7,
            pull_request: readyPull,
            repository,
            installation: { id: 1 },
            sender: user,
          },
        },
        context,
        "help",
      )[2];
      return review?._tag === "Enqueue" ? review.options.dedupeKey : undefined;
    };
    expect(reviewKeyFor("ready_for_review")).toBe(
      enqueue?._tag === "Enqueue" ? enqueue.options.dedupeKey : undefined,
    );
    expect(reviewKeyFor("ready_for_review")).toBe(reviewKeyFor("opened"));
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
    const fullEvent: WebhookEvent = {
      _tag: "IssueComment",
      payload: {
        action: "created",
        issue: { number: 7, pull_request: { url: "x" } },
        comment: { id: 99, body: "@cucabot full review", user },
        repository,
        installation: { id: 1 },
      },
    };
    const fullActions = routeWebhook(fullEvent, context, "help");
    expect(fullActions.map((action) => action._tag)).toEqual(["React", "NotifyWorking", "Enqueue"]);
    const [, fullNotify, fullEnqueue] = fullActions;
    expect(
      fullEnqueue?._tag === "Enqueue" &&
        fullEnqueue.job._tag === "ReviewPullRequest" &&
        fullEnqueue.job.mode,
    ).toBe("full");
    expect(fullNotify?._tag === "NotifyWorking" && fullNotify.body).toContain(
      "🔄 Re-reviewing this pull request",
    );

    const incrementalEvent: WebhookEvent = {
      _tag: "IssueComment",
      payload: {
        action: "created",
        issue: { number: 7, pull_request: { url: "x" } },
        comment: { id: 100, body: "@cucabot review", user },
        repository,
        installation: { id: 1 },
      },
    };
    const incrementalActions = routeWebhook(incrementalEvent, context, "help");
    const [, incNotify, incEnqueue] = incrementalActions;
    expect(
      incEnqueue?._tag === "Enqueue" &&
        incEnqueue.job._tag === "ReviewPullRequest" &&
        incEnqueue.job.mode,
    ).toBe("incremental");
    expect(incNotify?._tag === "NotifyWorking" && incNotify.body).toContain(
      "🔄 Re-reviewing your latest changes",
    );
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
    expect(actions[0]?._tag === "NotifyWorking" && actions[0].body).toContain(
      "🔄 Re-reviewing this pull request",
    );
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

  test("resolved threads mark findings resolved and extract memories when replied to", () => {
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
    expect(single).toEqual([{ _tag: "SetFindingStatus", commentIds: [5], status: "resolved" }]);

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

  test("completed workflows enqueue the CI fixer on failure or a review for the PR head on success", () => {
    const event: WebhookEvent = {
      _tag: "WorkflowRun",
      payload: {
        action: "completed",
        workflow_run: {
          id: 3,
          name: "ci",
          head_sha: "merge-sha",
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
    const [review] = routeWebhook(
      {
        ...event,
        payload: {
          ...event.payload,
          workflow_run: { ...event.payload.workflow_run, conclusion: "success" },
        },
      },
      context,
      "help",
    );
    expect(review?._tag === "Enqueue" && review.job).toMatchObject({
      _tag: "ReviewPullRequest",
      headSha: "abc",
    });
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
  test("shouldAutoReview honours auto, onPush (off by default) and afterWorkflow", () => {
    expect(shouldAutoReview("opened", config({}))).toBe(true);
    expect(shouldAutoReview("synchronize", defaultRepoConfig)).toBe(false);
    expect(shouldAutoReview("synchronize", config({ onPush: true }))).toBe(true);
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
      "🔍 Reviewing your pull request and generating a summary",
    );

    const draft = planPrStatus({ ...pull, draft: true }, "opened", defaultRepoConfig);
    expect(draft.willReview).toBe(false);
    expect(draft.willSummarize).toBe(true);
    expect(draft.owner).toBe("summary");
    expect(Option.getOrNull(draft.workingBody)).toContain("📝 Generating a PR summary");

    const draftNoSummary = planPrStatus({ ...pull, draft: true }, "opened", {
      ...defaultRepoConfig,
      summary: { ...defaultRepoConfig.summary, auto: false },
    });
    expect(draftNoSummary.owner).toBe("none");
    expect(Option.isNone(draftNoSummary.workingBody)).toBe(true);

    const syncDefault = planPrStatus(pull, "synchronize", defaultRepoConfig);
    expect(syncDefault.owner).toBe("none");
    expect(Option.isNone(syncDefault.workingBody)).toBe(true);

    const syncOptIn = planPrStatus(pull, "synchronize", config({ onPush: true }));
    expect(syncOptIn.owner).toBe("review");
    expect(Option.getOrNull(syncOptIn.workingBody)).toContain(
      "🔄 New commits pushed — re-reviewing in about 30 seconds",
    );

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

  test("reviewOwnsStatus does not clear active status on no-op synchronize pushes", () => {
    expect(reviewOwnsStatus(pull, "synchronize", defaultRepoConfig, defaultRepoConfig)).toBe(false);
    expect(reviewOwnsStatus(pull, "synchronize", defaultRepoConfig, config({ onPush: true }))).toBe(
      true,
    );
    expect(reviewOwnsStatus(pull, "opened", defaultRepoConfig, defaultRepoConfig)).toBe(true);
    expect(reviewOwnsStatus(pull, "opened", config({ auto: false }), defaultRepoConfig)).toBe(
      false,
    );
    expect(reviewOwnsStatus(pull, "command", config({ auto: false }), defaultRepoConfig)).toBe(
      true,
    );
  });

  test("legacy review jobs respect summary ownership and trigger eligibility", () => {
    const draft = { ...pull, draft: true };
    const noSummary = {
      ...defaultRepoConfig,
      summary: { ...defaultRepoConfig.summary, auto: false },
    };
    const disabled = { ...noSummary, reviews: { ...noSummary.reviews, auto: false } };

    expect(reviewOwnsStatus(pull, "opened", disabled, defaultRepoConfig)).toBe(true);
    expect(reviewOwnsStatus(draft, "opened", defaultRepoConfig, defaultRepoConfig)).toBe(false);
    expect(reviewOwnsStatus(draft, "opened", noSummary, noSummary)).toBe(false);
    expect(reviewOwnsStatus(pull, "synchronize", config({ onPush: true }), defaultRepoConfig)).toBe(
      true,
    );
    expect(reviewOwnsStatus(pull, "ready_for_review", defaultRepoConfig, defaultRepoConfig)).toBe(
      true,
    );
    expect(reviewOwnsStatus(pull, "workflow", defaultRepoConfig, defaultRepoConfig)).toBe(false);

    // New jobs carry the original status key even when the PR later becomes ineligible.
    expect(planPrStatus(pull, "opened", noSummary).owner).toBe("review");
    expect(planPrStatus(draft, "opened", noSummary).owner).toBe("none");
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
      upsertStatusComment(client, coords, 7, renderWorkingStatus("pr_open"), botUser.login),
    );
    expect(comments).toHaveLength(2);
    expect(comments[0]?.body).toContain("spoofed by human");
    expect(hasMarker(STATUS_MARKER, comments[1]?.body ?? "")).toBe(true);
    expect(comments[1]?.body).toContain("🔍 Reviewing your pull request");

    await Effect.runPromise(
      upsertStatusComment(client, coords, 7, renderWorkingStatus("rereview"), botUser.login),
    );
    expect(comments).toHaveLength(2);
    expect(comments[1]?.body).toContain("🔄 Re-reviewing your latest changes");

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
            body: renderWorkingStatus("pr_open"),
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
        renderWorkingStatus("rereview"),
        botUser.login,
      ),
    );
    expect(result.id).toBe(51);
    expect(createdBody).toContain("🔄 Re-reviewing your latest changes");
  });

  test("review status cleanup is limited to the run that posted the comment", async () => {
    const botUser = { login: "cucabot[bot]", id: 2, type: "Bot" };
    const comments: Array<{
      id: number;
      body: string;
      user: typeof botUser;
      created_at: string;
      html_url: string;
    }> = [];
    let nextId = 50;
    const client: StatusClient = {
      listIssueComments: () => Effect.sync(() => [...comments]),
      createIssueComment: (_coords, _number, body) =>
        Effect.sync(() => {
          const id = nextId++;
          const html_url = `https://example.com/${id}`;
          comments.push({ id, body, user: botUser, created_at: "2026-12-01T00:00:00Z", html_url });
          return { id, html_url };
        }),
      updateIssueComment: (_coords, id, body) =>
        Effect.sync(() => {
          const comment = comments.find((entry) => entry.id === id);
          if (comment !== undefined) {
            comment.body = body;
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
    const coordinates = { owner: "acme", repo: "app" };
    const post = (key: string) =>
      Effect.runPromise(
        upsertStatusComment(
          client,
          coordinates,
          7,
          renderWorkingStatus("review"),
          botUser.login,
          key,
        ),
      );
    const clear = (key?: string) =>
      Effect.runPromise(clearStatusComment(client, coordinates, 7, botUser.login, key));
    const notice = (key: string) =>
      Effect.runPromise(
        updateReviewStatus(
          client,
          coordinates,
          7,
          renderStatusNotice("Skipped this review: superseded by newer commit."),
          botUser.login,
          key,
        ),
      );

    const newer = await post("new");
    const old = await post("old");
    const duplicate = await post("old");
    expect(duplicate.id).toBe(old.id);

    expect(newer.id).not.toBe(old.id);
    expect(comments.map(({ id }) => id)).toEqual([newer.id, old.id]);
    await clear("old");
    await clear();
    await notice("old");
    expect(comments.map(({ id }) => id)).toEqual([newer.id]);
    expect(comments[0]?.body).toContain("Reviewing your pull request");

    await clear("new");
    expect(comments).toHaveLength(0);

    await post("manual");
    await notice("manual");
    expect(comments).toHaveLength(1);
    expect(comments[0]?.body).toContain("Skipped this review: superseded by newer commit.");

    // Preserving the review key lets clearStatusComment target the updated comment directly.
    await clear("manual");
    expect(comments).toHaveLength(0);

    // A later successful review clears stale failure/skip notices from earlier attempts
    // without touching another review's active working-status comment.
    await post("failed");
    await Effect.runPromise(
      updateReviewStatus(
        client,
        coordinates,
        7,
        renderStatusNotice("⚠️ Could not review this PR: No model credential configured."),
        botUser.login,
        "failed",
      ),
    );
    await post("active");
    await post("succeeded");
    const newerNotice = await post("newer-failure");
    await Effect.runPromise(
      updateReviewStatus(
        client,
        coordinates,
        7,
        renderStatusNotice("⏭️ Skipped this review: superseded."),
        botUser.login,
        "newer-failure",
      ),
    );
    await Effect.runPromise(
      clearStatusComment(client, coordinates, 7, botUser.login, "succeeded", {
        clearStaleReviewNotices: true,
      }),
    );
    expect(comments).toHaveLength(2);
    expect(comments[1]?.id).toBe(newerNotice.id);
    await Effect.runPromise(
      clearStatusComment(client, coordinates, 7, botUser.login, null, {
        clearStaleReviewNotices: true,
      }),
    );
    expect(comments).toHaveLength(1);
    expect(comments[0]?.body).toContain("Reviewing your pull request");
  });
});

describe("remember command", () => {
  test("queues nothing: it is handled inline with an acknowledgement", () => {
    const actions = commandActions(
      { _tag: "Remember", rule: "money is integer cents" },
      { installationId: 1, repoId: 2, owner: "acme", repo: "shop" },
      7,
      { id: 9, kind: "issue", author: "alice" },
      "help",
    );
    expect(actions.map((action) => action._tag)).toEqual(["React", "Remember"]);
  });

  test("an empty rule gets usage help", () => {
    const actions = commandActions(
      { _tag: "Remember", rule: "" },
      { installationId: 1, repoId: 2, owner: "acme", repo: "shop" },
      7,
      { id: 9, kind: "issue", author: "alice" },
      "help",
    );
    expect(actions.map((action) => action._tag)).toEqual(["Reply"]);
  });

  test("stored rules are one trimmed line", () => {
    expect(rememberedRule("  money\n is   cents  ")).toBe("money is cents");
    expect(rememberedRule("x".repeat(600))).toHaveLength(500);
  });
});
