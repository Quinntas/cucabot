import type { PullRequest } from "@cucabot/github";

/** An untracked open PR younger than this is treated as a missed `opened` delivery. */
export const MISSED_OPEN_WINDOW_MILLIS = 6 * 60 * 60 * 1000;
/** Most events replayed per repository in one pass, so a long outage can't flood the queue. */
export const MAX_REPLAYS_PER_REPO = 20;
/** `GitHubClient.listOpenPulls` returns at most this many PRs, newest first. */
export const OPEN_PULLS_LIST_CAP = 300;

export interface TrackedPull {
  readonly number: number;
  readonly headSha: string;
}

export type ReconcileStep =
  | { readonly action: "opened" | "synchronize"; readonly pull: PullRequest }
  | { readonly action: "closed"; readonly number: number };

/**
 * Pure: the pull request events GitHub should have delivered but the server never
 * saw, from the open PRs on GitHub vs the PRs tracked as open:
 * - an open PR that isn't tracked and was opened recently → `opened`
 * - a tracked PR whose head moved without us seeing it → `synchronize`
 * - a PR tracked as open that GitHub no longer lists as open → `closed`
 * Older untracked PRs are left alone (they predate enabling the repository).
 * When the open list hit its cap, tracked PRs older than the oldest listed one may
 * still be open, so they are not treated as closed.
 */
export const planReconcile = (input: {
  readonly open: ReadonlyArray<PullRequest>;
  readonly tracked: ReadonlyArray<TrackedPull>;
  readonly now: number;
}): ReadonlyArray<ReconcileStep> => {
  const tracked = new Map(input.tracked.map((pull) => [pull.number, pull]));
  const openNumbers = new Set(input.open.map((pull) => pull.number));
  const forOpen = input.open.flatMap((pull): ReadonlyArray<ReconcileStep> => {
    const row = tracked.get(pull.number);
    if (row === undefined) {
      const openedAt = Date.parse(pull.created_at);
      return Number.isFinite(openedAt) && input.now - openedAt <= MISSED_OPEN_WINDOW_MILLIS
        ? [{ action: "opened", pull }]
        : [];
    }
    return row.headSha === pull.head.sha ? [] : [{ action: "synchronize", pull }];
  });
  const truncated = input.open.length >= OPEN_PULLS_LIST_CAP;
  const oldestListed = Math.min(...input.open.map((pull) => pull.number));
  const closed = input.tracked
    .filter((row) => !openNumbers.has(row.number) && (!truncated || row.number > oldestListed))
    .map((row): ReconcileStep => ({ action: "closed", number: row.number }));
  return [...forOpen, ...closed].slice(0, MAX_REPLAYS_PER_REPO);
};
