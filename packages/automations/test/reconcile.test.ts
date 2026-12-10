import { describe, expect, test } from "bun:test";
import type { PullRequest } from "@cucabot/github";
import {
  MAX_REPLAYS_PER_REPO,
  MISSED_OPEN_WINDOW_MILLIS,
  OPEN_PULLS_LIST_CAP,
  planReconcile,
} from "../src/reconcile.ts";

const NOW = Date.parse("2026-12-09T12:00:00Z");

const pullAt = (number: number, createdAt: number, sha = `sha${number}`): PullRequest => ({
  number,
  title: `PR ${number}`,
  body: null,
  state: "open",
  draft: false,
  merged: false,
  merged_at: null,
  closed_at: null,
  created_at: new Date(createdAt).toISOString(),
  html_url: `https://github.com/acme/app/pull/${number}`,
  user: { login: "dev", id: 1, type: "User" },
  labels: [],
  head: { sha, ref: `branch-${number}`, repo: { id: 10, full_name: "acme/app" } },
  base: { sha: "base", ref: "main", repo: { id: 10, full_name: "acme/app" } },
  additions: 1,
  deletions: 0,
  changed_files: 1,
});

const describeSteps = (steps: ReturnType<typeof planReconcile>) =>
  steps.map((step) =>
    step.action === "closed" ? `closed #${step.number}` : `${step.action} #${step.pull.number}`,
  );

describe("planReconcile", () => {
  test("replays a recent untracked PR as opened, but leaves older ones alone", () => {
    const steps = planReconcile({
      open: [pullAt(1, NOW - 60_000), pullAt(2, NOW - MISSED_OPEN_WINDOW_MILLIS - 1)],
      tracked: [],
      now: NOW,
    });
    expect(describeSteps(steps)).toEqual(["opened #1"]);
  });

  test("replays a moved head as synchronize and skips PRs that are up to date", () => {
    const steps = planReconcile({
      open: [pullAt(3, NOW - 86_400_000, "new"), pullAt(4, NOW - 86_400_000, "same")],
      tracked: [
        { number: 3, headSha: "old" },
        { number: 4, headSha: "same" },
      ],
      now: NOW,
    });
    expect(describeSteps(steps)).toEqual(["synchronize #3"]);
  });

  test("replays a tracked PR missing from the open list as closed", () => {
    const steps = planReconcile({
      open: [],
      tracked: [{ number: 5, headSha: "x" }],
      now: NOW,
    });
    expect(describeSteps(steps)).toEqual(["closed #5"]);
  });

  test("a capped open list doesn't close tracked PRs older than its oldest entry", () => {
    const open = Array.from({ length: OPEN_PULLS_LIST_CAP }, (_, index) =>
      pullAt(1000 + index, NOW - 86_400_000, `sha${1000 + index}`),
    );
    const steps = planReconcile({
      open,
      tracked: [
        { number: 5, headSha: "old" },
        { number: 1100, headSha: "sha1100" },
        { number: 2000, headSha: "x" },
      ],
      now: NOW,
    });
    expect(describeSteps(steps)).toEqual(["closed #2000"]);
  });

  test("caps the replays per repository", () => {
    const open = Array.from({ length: MAX_REPLAYS_PER_REPO + 5 }, (_, index) =>
      pullAt(index + 1, NOW - 1000),
    );
    expect(planReconcile({ open, tracked: [], now: NOW })).toHaveLength(MAX_REPLAYS_PER_REPO);
  });

  test("ignores a PR with an unparseable creation date", () => {
    const broken = { ...pullAt(6, NOW), created_at: "not a date" };
    expect(planReconcile({ open: [broken], tracked: [], now: NOW })).toEqual([]);
  });
});
