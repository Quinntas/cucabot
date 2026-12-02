import { describe, expect, it } from "bun:test";
import type { RepositoryView } from "@cucabot/contract";
import { Option } from "effect";
import { parseArgs, stringFlag } from "../src/args.ts";
import { formatReviewOutput } from "../src/format.ts";
import { diffFilePaths, parseGitHubRemote } from "../src/git.ts";
import { matchRepository } from "../src/run.ts";

describe("CLI arg parser", () => {
  it("parses commands, value flags, and boolean flags", () => {
    const parsed = parseArgs(["review", "--branch", "origin/main", "--agent", "--json"]);
    expect(parsed.command).toBe("review");
    expect(stringFlag(parsed, "branch")).toBe("origin/main");
    expect(parsed.flags["agent"]).toBe(true);
    expect(parsed.flags["json"]).toBe(true);
  });

  it("supports --key=value syntax and positionals", () => {
    const parsed = parseArgs(["pr", "review", "42", "--repo=Quinntas/cucabot", "--full"]);
    expect(parsed.command).toBe("pr");
    expect(parsed.positionals).toEqual(["review", "42"]);
    expect(stringFlag(parsed, "repo")).toBe("Quinntas/cucabot");
    expect(parsed.flags["full"]).toBe(true);
  });
});

describe("Git remote & diff helpers", () => {
  it("parses HTTPS and SSH GitHub remotes", () => {
    expect(
      Option.getOrUndefined(parseGitHubRemote("https://github.com/Quinntas/cucabot.git")),
    ).toEqual({
      owner: "Quinntas",
      repo: "cucabot",
    });
    expect(Option.getOrUndefined(parseGitHubRemote("git@github.com:Quinntas/cucabot.git"))).toEqual(
      {
        owner: "Quinntas",
        repo: "cucabot",
      },
    );
  });

  it("extracts changed file paths from unified diffs", () => {
    const paths = diffFilePaths(
      "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\ndiff --git a/src/b.ts b/src/b.ts\n",
    );
    expect(paths).toEqual(["src/a.ts", "src/b.ts"]);
  });
});

describe("Review terminal formatting", () => {
  it("formats findings and suggestions cleanly", () => {
    const output = formatReviewOutput({
      verdict: "needs_changes",
      reviewedFiles: 2,
      findings: [
        {
          path: "src/auth.ts",
          line: 14,
          endLine: 16,
          severity: "high",
          category: "security",
          blocker: true,
          confidence: 0.95,
          title: "Missing signature check",
          explanation: "Verify HMAC before parsing JSON.",
          suggestion: "if (!verify(sig)) return 401;",
        },
      ],
      secrets: [],
      guidelinesApplied: ["REVIEW.md"],
      model: "gemini-2.5-pro",
      durationMillis: 4200,
      reviewId: "rev-123",
      reportUrl: "http://localhost:3091/1/reviews/rev-123",
    });
    expect(output).toContain("Status: Needs Changes");
    expect(output).toContain("[HIGH] BLOCKER src/auth.ts:14-16");
    expect(output).toContain("Suggested fix:");
    expect(output).toContain("Details: http://localhost:3091/1/reviews/rev-123");
  });
});

describe("Repository matching", () => {
  const repos: ReadonlyArray<RepositoryView> = [
    {
      id: 101,
      installationId: 1,
      owner: "Quinntas",
      name: "cucabot",
      defaultBranch: "main",
      private: false,
      enabled: true,
      indexedSha: null,
      indexedAt: null,
    },
    {
      id: 202,
      installationId: 1,
      owner: "Quinntas",
      name: "flow",
      defaultBranch: "main",
      private: true,
      enabled: false,
      indexedSha: null,
      indexedAt: null,
    },
  ];

  it("matches by numeric id, owner/name, or short name", () => {
    expect(Option.getOrUndefined(matchRepository(repos, "101"))?.name).toBe("cucabot");
    expect(Option.getOrUndefined(matchRepository(repos, "quinntas/flow"))?.id).toBe(202);
    expect(Option.getOrUndefined(matchRepository(repos, "FLOW"))?.id).toBe(202);
    expect(Option.isNone(matchRepository(repos, "missing"))).toBe(true);
  });
});
