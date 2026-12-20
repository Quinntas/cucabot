import { describe, expect, test } from "bun:test";
import { toChangedFile } from "@cucabot/github";
import { Effect, Option, Result } from "effect";
import {
  answerFileContext,
  applyEdits,
  applyFileEdits,
  extractFailure,
  implicatedPaths,
  isAllowedAdditionalFixPath,
  parseBump,
  prioritizeFilesForQuestion,
  renderReleaseNotes,
  renderFiles,
} from "../src/index.ts";

describe("edits", () => {
  test("prompt line numbers preserve blank lines and source indentation", () => {
    expect(renderFiles(new Map([["a.ts", "one\n\n  two"]]))).toContain("1|one\n2|\n3|  two");
  });
  test("applies unique search/replace edits", () => {
    const result = applyEdits("const a = 1;\nconst b = 2;\n", [
      { search: "const b = 2;", replace: "const b = 3;" },
    ]);
    expect(Result.getOrThrow(result)).toBe("const a = 1;\nconst b = 3;\n");
  });

  test("rejects ambiguous or missing snippets", () => {
    expect(Result.isFailure(applyEdits("x x", [{ search: "x", replace: "y" }]))).toBe(true);
    expect(Result.isFailure(applyEdits("abc", [{ search: "zzz", replace: "y" }]))).toBe(true);
  });

  test("replacement strings are literal (no $ patterns)", () => {
    expect(Result.getOrThrow(applyEdits("a", [{ search: "a", replace: "$&$&" }]))).toBe("$&$&");
  });

  test("applyFileEdits collects failures and drops no-op changes", () => {
    const originals = new Map([
      ["a.ts", "one"],
      ["b.ts", "two"],
    ]);
    const ok = applyFileEdits(originals, [
      { path: "a.ts", edits: [{ search: "one", replace: "uno" }] },
      { path: "b.ts", edits: [{ search: "two", replace: "two" }] },
    ]);
    expect(Result.getOrThrow(ok)).toEqual([{ path: "a.ts", content: "uno" }]);
    const failed = applyFileEdits(originals, [{ path: "c.ts", edits: [] }]);
    expect(Result.isFailure(failed)).toBe(true);
  });
});

test("additional review fixes require an explicitly provided, editable file", () => {
  const allowed = new Set(["src/helper.ts", "src/../helper.ts", ".github/workflows/build.yml"]);
  expect(isAllowedAdditionalFixPath("src/helper.ts", allowed)).toBe(true);
  expect(isAllowedAdditionalFixPath("src/other.ts", allowed)).toBe(false);
  expect(isAllowedAdditionalFixPath("src/../helper.ts", allowed)).toBe(false);
  expect(isAllowedAdditionalFixPath(".github/workflows/build.yml", allowed)).toBe(false);
});

describe("ci logs", () => {
  const log = [
    "2026-01-01T00:00:00.0000000Z Run bun test",
    "2026-01-01T00:00:01.0000000Z \u001B[31merror: expected 2 to be 3\u001B[0m",
    "2026-01-01T00:00:01.0000000Z     at src/math.test.ts:12:5",
    "2026-01-01T00:00:02.0000000Z ##[error]Process completed with exit code 1.",
  ].join("\n");

  test("extractFailure strips timestamps and ANSI", () => {
    const excerpt = extractFailure(log);
    expect(excerpt).toContain("error: expected 2 to be 3");
    expect(excerpt).not.toContain("2026-01-01T");
    expect(excerpt).not.toContain("\u001B[");
  });

  test("implicatedPaths resolves mentioned repo files", () => {
    expect(implicatedPaths(log, new Set(["src/math.test.ts", "src/other.ts"]))).toEqual([
      "src/math.test.ts",
    ]);
  });
});

describe("dependency bundler", () => {
  test("parses bumps and detects majors", () => {
    expect(Option.getOrNull(parseBump(4, "Bump effect from 3.19.0 to 4.1.7"))).toEqual({
      number: 4,
      name: "effect",
      from: "3.19.0",
      to: "4.1.7",
      major: true,
    });
    expect(
      Option.getOrNull(parseBump(5, "chore(deps): bump zod from v3.23.0 to v3.24.1"))?.major,
    ).toBe(false);
    expect(Option.isNone(parseBump(6, "Update readme"))).toBe(true);
  });
});

const changed = (filename: string, status: string, patch?: string) =>
  toChangedFile({
    filename,
    status,
    additions: 1,
    deletions: 1,
    ...(patch === undefined ? {} : { patch }),
  });

describe("answerQuestion helpers", () => {
  test("keeps targeted patches and looks up omitted lockfiles on the correct side", async () => {
    const files = [
      changed("huge.ts", "modified", "@@ -1 +1 @@\n+" + "x".repeat(70_000)),
      ...Array.from({ length: 205 }, (_, i) => changed(`unrelated-${i}.ts`, "modified")),
      changed("pnpm-lock.yaml", "removed"),
      changed("bun.lock", "added"),
      changed("apps/web/Dockerfile", "modified", "@@ -1 +1 @@\n+RUN bun install"),
    ];
    const reads: Array<string> = [];
    const context = await Effect.runPromise(
      answerFileContext(
        files,
        "Compare @grpc/grpc-js in bun.lock and pnpm-lock.yaml. Check the Dockerfile.",
        "Earlier: huge.ts",
        (path, side) => {
          reads.push(`${side}:${path}`);
          return Effect.succeed(Option.some("other\n".repeat(2000) + "@grpc/grpc-js@1.14.0"));
        },
      ),
    );
    expect(reads.toSorted()).toEqual(["base:pnpm-lock.yaml", "head:bun.lock"]);
    expect(context).toContain("pnpm-lock.yaml (removed");
    expect(context).toContain("RUN bun install");
    expect(context.match(/@grpc\/grpc-js@1\.14\.0/g)).toHaveLength(2);
    expect(context.length).toBeLessThan(85_000);
  });

  test("prioritizes files mentioned in the question ahead of unrelated diffs", () => {
    const files = [
      changed("apps/a/src/one.ts", "modified"),
      changed("apps/frontend/package.json", "modified"),
      changed("apps/backend/Dockerfile", "modified"),
      changed("bun.lock", "added"),
    ];
    const ordered = prioritizeFilesForQuestion(
      files,
      "Check apps/frontend/package.json and the Dockerfile, vite is never in an image.",
    );
    expect(ordered.map((file) => file.path)).toEqual([
      "apps/frontend/package.json",
      "apps/backend/Dockerfile",
      "apps/a/src/one.ts",
      "bun.lock",
    ]);
  });
});

describe("release notes", () => {
  test("renders only non-empty sections", () => {
    const body = renderReleaseNotes({
      features: ["Add SSO"],
      improvements: [],
      fixes: ["Fix crash"],
      breaking: [],
    });
    expect(body).toContain("### ✨ Features");
    expect(body).toContain("### 🐛 Bug Fixes");
    expect(body).not.toContain("Improvements");
  });
});
