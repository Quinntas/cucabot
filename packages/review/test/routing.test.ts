import { describe, expect, test } from "bun:test";
import { type ChangedFile, toChangedFile } from "@cucabot/github";
import {
  labelChanges,
  ownersOf,
  parseCodeOwners,
  rankReviewers,
  recencyWeight,
  renderRoutingComment,
  riskLabel,
  sizeLabel,
  splitSuggestion,
  splitThreshold,
} from "../src/index.ts";

const changed = (path: string, additions: number): ChangedFile =>
  toChangedFile({ filename: path, status: "modified", additions, deletions: 0 });

describe("labels", () => {
  test("size labels follow changed lines", () => {
    expect(sizeLabel(5).name).toBe("size/XS");
    expect(sizeLabel(120).name).toBe("size/M");
    expect(sizeLabel(5_000).name).toBe("size/XL");
  });

  test("only managed labels are added or removed", () => {
    const { add, remove } = labelChanges(
      ["size/S", "risk/high", "bug"],
      [sizeLabel(120), riskLabel("high")],
    );
    expect(add.map((label) => label.name)).toEqual(["size/M"]);
    expect(remove).toEqual(["size/S"]);
  });
});

describe("splitSuggestion", () => {
  test("groups a large PR by package, largest first", () => {
    const groups = splitSuggestion(
      [
        changed("packages/api/src/a.ts", 700),
        changed("packages/api/src/b.ts", 100),
        changed("apps/web/src/page.tsx", 400),
        changed("README.md", 10),
      ],
      1_000,
    );
    expect(groups).toEqual([
      { area: "packages/api", files: 2, lines: 800 },
      { area: "apps/web", files: 1, lines: 400 },
      { area: "(root)", files: 1, lines: 10 },
    ]);
  });

  test("stays quiet under the threshold or within one area", () => {
    expect(splitSuggestion([changed("src/a.ts", 2_000)], 1_000)).toEqual([]);
    expect(splitSuggestion([changed("a/x.ts", 10), changed("b/y.ts", 10)], 1_000)).toEqual([]);
    expect(splitSuggestion([changed("a/x.ts", 900), changed("b/y.ts", 900)], 0)).toEqual([]);
  });

  test("ignores lockfile lines when deciding whether to suggest a split", () => {
    expect(
      splitSuggestion([changed("bun.lock", 25_000), changed("apps/web/src/a.ts", 100)], 1_000),
    ).toEqual([]);
    expect(
      splitSuggestion(
        [
          changed("bun.lock", 25_000),
          changed("packages/api/src/a.ts", 700),
          changed("apps/web/src/page.tsx", 400),
        ],
        1_000,
      ),
    ).toEqual([
      { area: "packages/api", files: 1, lines: 700 },
      { area: "apps/web", files: 1, lines: 400 },
    ]);
  });
});

describe("reviewers", () => {
  test("CODEOWNERS: the last matching rule wins and teams are skipped", () => {
    const rules = parseCodeOwners(
      ["# owners", "* @lead", "/src/auth/ @alice @acme/security", "*.sql @dba  # db"].join("\n"),
    );
    expect(ownersOf(rules, "src/auth/login.ts")).toEqual(["alice"]);
    expect(ownersOf(rules, "db/schema.sql")).toEqual(["dba"]);
    expect(ownersOf(rules, "README.md")).toEqual(["lead"]);
  });

  test("ranks people by summed signals, without the author, bots or requested reviewers", () => {
    const ranked = rankReviewers(
      [
        { login: "alice", weight: 3, reason: "code owner" },
        { login: "bob", weight: 1, reason: "recent commits" },
        { login: "bob", weight: 1, reason: "recent commits" },
        { login: "carol", weight: 5, reason: "recent commits" },
        { login: "author", weight: 9, reason: "recent commits" },
        { login: "renovate[bot]", weight: 9, reason: "recent commits" },
      ],
      "author",
      2,
      ["carol"],
    );
    expect(ranked.map((reviewer) => reviewer.login)).toEqual(["alice", "bob"]);
    expect(ranked[1]?.reasons).toEqual(["recent commits"]);
  });

  test("recent commits weigh more than old ones", () => {
    const now = Date.parse("2026-12-14T00:00:00Z");
    expect(recencyWeight("2026-12-14T00:00:00Z", now)).toBe(1);
    expect(recencyWeight("2025-12-14T00:00:00Z", now)).toBeLessThan(0.3);
  });

  test("the routing section does not ping suggested reviewers", () => {
    const body = renderRoutingComment({
      reviewers: [{ login: "alice", score: 3, reasons: ["code owner of `src/a.ts`"] }],
      assigned: [],
      split: [],
      changedLines: 10,
    });
    expect(body).toContain("`@alice`");
    expect(body).toContain("Suggested reviewers");
    expect(
      renderRoutingComment({ reviewers: [], assigned: [], split: [], changedLines: 10 }),
    ).toBeNull();
  });
});

describe("splitThreshold", () => {
  test("the settings toggle turns the split suggestion on and off", () => {
    expect(splitThreshold({ splitNudge: true, splitNudgeLines: 1_000 })).toBe(1_000);
    expect(splitThreshold({ splitNudge: false, splitNudgeLines: 1_000 })).toBe(0);
  });
});
