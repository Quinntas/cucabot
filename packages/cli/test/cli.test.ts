import { describe, expect, it } from "bun:test";
import type { RepositoryView } from "@cucabot/contract";
import { Option } from "effect";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, stringFlag } from "../src/args.ts";
import { formatReviewOutput } from "../src/format.ts";
import {
  assertRepoRelativePaths,
  collectDiff,
  diffFilePaths,
  filterUnignoredPaths,
  parseGitHubRemote,
  readFileSnapshots,
  resolveCommitRef,
} from "../src/git.ts";
import { handleMcpRequest, MCP_TOOLS } from "../src/mcp.ts";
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

  it("excludes ignored paths from graph snapshots", async () => {
    const root = mkdtempSync(join(tmpdir(), "cucabot-ignored-"));
    try {
      expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
      writeFileSync(join(root, ".gitignore"), ".env.local\n");
      writeFileSync(join(root, ".env.local"), "TEST_VALUE=placeholder\n");
      writeFileSync(join(root, "app.ts"), "export {};\n");
      expect(await filterUnignoredPaths(root, [".env.local", "app.ts"])).toEqual(["app.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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

  it("does not say the code looks good when files were left out", () => {
    const output = formatReviewOutput({
      verdict: "ready_to_merge",
      reviewedFiles: 150,
      omittedFiles: [{ path: "src/big.ts", changes: 3000, reason: "max-file-lines" }],
      findings: [],
      secrets: [],
      guidelinesApplied: [],
      model: "m",
      durationMillis: 1000,
    });
    expect(output).toContain("Status: Partly Reviewed");
    expect(output).toContain("1 file wasn't reviewed because");
    expect(output).not.toContain("Looks Good");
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

const noopMcp = async () => ({ ok: true });

const expectRejected = async (fn: () => Promise<unknown>, pattern: string) => {
  try {
    await fn();
    throw new Error("Expected promise to reject");
  } catch (error) {
    expect(error instanceof Error ? error.message : String(error)).toContain(pattern);
  }
};

describe("MCP stdio server protocol", () => {
  it("handles initialize, tools/list, tools/call, unknown tools, and notifications", async () => {
    const init = await handleMcpRequest({ id: 1, method: "initialize" }, noopMcp);
    expect(init?.result).toMatchObject({
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
    });

    const list = await handleMcpRequest({ id: 2, method: "tools/list" }, noopMcp);
    expect(list?.result).toEqual({ tools: MCP_TOOLS });

    const call = await handleMcpRequest(
      {
        id: 3,
        method: "tools/call",
        params: { name: "cucabot_review", arguments: { staged: true } },
      },
      async (name, args) => ({ tool: name, staged: args["staged"] }),
    );
    expect(call?.result).toEqual({
      content: [
        {
          type: "text",
          text: JSON.stringify({ tool: "cucabot_review", staged: true }, null, 2),
        },
      ],
    });

    const unknown = await handleMcpRequest(
      { id: 4, method: "tools/call", params: { name: "nope", arguments: {} } },
      noopMcp,
    );
    expect(unknown?.error?.code).toBe(-32602);

    const notif = await handleMcpRequest({ method: "notifications/initialized" }, noopMcp);
    expect(notif).toBeNull();
  });

  it("blocks absolute paths, parent traversal, and escaping symlinks in file snapshots", () => {
    const base = mkdtempSync(join(tmpdir(), "cucabot-cli-test-"));
    try {
      const repoDir = join(base, "repo");
      const outsideFile = join(base, "secret.txt");
      mkdirSync(join(repoDir, "src"), { recursive: true });
      writeFileSync(join(repoDir, "src", "ok.ts"), "export const ok = 1;\n");
      writeFileSync(outsideFile, "TOP_SECRET");

      expect(
        readFileSnapshots(repoDir, ["src/ok.ts", "../secret.txt", outsideFile, "/etc/passwd"]),
      ).toEqual([{ path: "src/ok.ts", content: "export const ok = 1;\n" }]);

      expect(() => assertRepoRelativePaths(repoDir, ["../secret.txt"])).toThrow();
      expect(() => assertRepoRelativePaths(repoDir, [outsideFile])).toThrow();
      expect(() => assertRepoRelativePaths(repoDir, ["/etc/passwd"])).toThrow();
      expect(() => assertRepoRelativePaths(repoDir, [".git/config"])).toThrow();
      expect(() => assertRepoRelativePaths(repoDir, ["src/ok.ts"])).not.toThrow();

      let linked = false;
      const linkPath = join(repoDir, "src", "escape.ts");
      try {
        symlinkSync(outsideFile, linkPath);
        linked = true;
      } catch {
        // Unprivileged Windows environments may disallow symlink creation.
      }
      if (linked) {
        expect(readFileSnapshots(repoDir, ["src/escape.ts"])).toEqual([]);
        expect(() => assertRepoRelativePaths(repoDir, ["src/escape.ts"])).toThrow();
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("rejects option-like or unknown branch refs before calling git diff", async () => {
    await expectRejected(() => resolveCommitRef("--output=pwned.txt"), "Invalid git ref");
    await expectRejected(() => collectDiff({ branch: "--output=pwned.txt" }), "Invalid git ref");
    await expectRejected(() => collectDiff({ branch: "--no-index" }), "Invalid git ref");
    const headSha = await resolveCommitRef("HEAD");
    expect(headSha).toMatch(/^[0-9a-f]{40,64}$/i);
  });
});
