import { describe, expect, test } from "bun:test";
import { CodeGraph, emptyContext } from "@cucabot/code-graph";
import { defaultRepoConfig } from "@cucabot/config";
import { toChangedFile } from "@cucabot/github";
import { selectPatternRules } from "@cucabot/guidelines";
import { scriptedLlm } from "@cucabot/llm";
import { Effect, Layer } from "effect";
import { reviewDiff } from "../src/plan.ts";
import { systemPrompt } from "../src/prompts.ts";
import { runPasses } from "../src/reviewer/passes.ts";
import { generateSummary, summaryDiff, summaryImpact } from "../src/summary.ts";

const added = (filename: string, text: string) =>
  toChangedFile({
    filename,
    status: "added",
    additions: 1,
    deletions: 0,
    patch: `@@ -0,0 +1 @@\n+${text}`,
  });

describe("Prompt budgets", () => {
  test("compact diffs preserve rename, hunk scope, indentation and exact new-side numbers", () => {
    const file = toChangedFile({
      filename: "new.ts",
      previous_filename: "old.ts",
      status: "renamed",
      additions: 3,
      deletions: 1,
      patch:
        "@@ -7,2 +7,3 @@ function f() {\n   guard();\n-  old();\n+  next();\n+\n@@ -99 +100 @@\n+last();",
    });
    expect(reviewDiff(file)).toBe(
      [
        "File: new.ts (renamed from old.ts)",
        "@@7 function f() {",
        "   guard();",
        "-  old();",
        "8+  next();",
        "9+",
        "100+last();",
      ].join("\n"),
    );
  });

  test("long additions keep every line and bound the distance between line anchors", () => {
    const source = Array.from({ length: 21 }, (_, index) =>
      index === 4 ? "" : `  value(${index});`,
    );
    const file = toChangedFile({
      filename: "example.ts",
      status: "modified",
      additions: 21,
      deletions: 1,
      patch: [
        "@@ -9,7 +9,27 @@ fn()",
        " first",
        " second",
        " nearest",
        "-old",
        ...source.map((line) => "+" + line),
        " last",
        " extra",
        " more",
      ].join("\n"),
    });
    expect(reviewDiff(file).split("\n")).toEqual([
      "File: example.ts",
      "@@9 fn()",
      " first",
      " second",
      " nearest",
      "-old",
      "+12-27",
      ...source.slice(0, 16),
      "+28-32",
      ...source.slice(16),
      " last",
      " extra",
      " more",
    ]);
  });

  test("bundle excerpts retain the actual edits, including unmatched insertions", () => {
    const bundle = Array.from({ length: 5000 }, (_, i) => `run(${i});`).join("");
    const before = bundle + "old();" + bundle.slice(0, 6000);
    const after =
      bundle.replace("run(2100);", "run(2100);checkAccess();") +
      "newCode();" +
      bundle.slice(0, 6000);
    const patch = `@@ -1 +1 @@\n-${before}\n+${after}`;
    const file = toChangedFile({
      filename: "main.js",
      status: "modified",
      additions: 1,
      deletions: 1,
      patch,
    });
    const diff = reviewDiff(file);
    expect(diff.length).toBeLessThan(patch.length / 4);
    expect(diff).toContain("(2100);checkAccess();run(210");
    expect(diff).toContain("newCode();");
    expect(diff).toContain("old();");
    expect(diff).toContain("[… = unchanged]");
    expect(file.hunks[0]?.lines[1]?.content).toBe(after);
    expect(reviewDiff(added("bundle.js", bundle + bundle + bundle))).toContain(
      bundle + bundle + bundle,
    );
  });

  test("ambiguous repeats, standalone deletions and ordinary scripts remain intact on the new side", () => {
    const dense = "a();".repeat(7_000);
    const before = dense + "before();" + dense;
    const after = dense + "after();" + dense;
    const patch = `@@ -1,3 +1,2 @@\n-${before}\n+${after}\n unchanged\n-${dense}removed();${dense}`;
    const file = toChangedFile({
      filename: "bundle.js",
      status: "modified",
      additions: 1,
      deletions: 2,
      patch,
    });
    const diff = reviewDiff(file);
    expect(diff).toContain(`-${before}`);
    expect(diff).toContain(`1+${after}`);
    expect(diff).toContain("removed();");
    expect(file.patch).toBe(patch);
    expect(reviewDiff({ ...file, path: "source.ts" })).toContain(before);
    const small = toChangedFile({
      filename: "small.js",
      status: "modified",
      additions: 1,
      deletions: 1,
      patch: `@@ -1 +1 @@\n-${dense}\n+${dense}changed();`,
    });
    expect(reviewDiff(small)).toContain(`-${dense}`);
  });

  test("one request per batch keeps all review categories and batch-specific context", async () => {
    const files = ["a.ts", "b.ts"].map((path) => added(path, "x".repeat(60_000)));
    const prompts: Array<string> = [];
    const llm = scriptedLlm((_, prompt) => {
      prompts.push(prompt);
      return { findings: [] };
    });
    await Effect.runPromise(
      runPasses(llm, "medium", files, {
        title: "Example",
        description: "",
        guidelines: [
          { title: "Project rules", label: "Global", priority: 1, content: "All files" },
          ...selectPatternRules(
            files.map((f) => f.path),
            files.map((f) => ({ pattern: f.path, instructions: "Rule for " + f.path })),
          ),
        ],
        memories: "Team lessons",
        research: "External facts",
        removedFiles: ["obsolete.ts"],
        reviewContext: {
          ...emptyContext,
          items: files.map(({ path }) => ({
            path,
            kind: "enclosing",
            title: "Header",
            startLine: 1,
            endLine: 1,
            snippet: `header of ${path}`,
          })),
        },
      }),
    );
    expect(prompts).toHaveLength(2);
    for (const file of files) {
      const matching = prompts.filter((prompt) => prompt.includes(`File: ${file.path}`));
      expect(matching).toHaveLength(1);
      expect(prompts.filter((prompt) => prompt.includes("Rule for " + file.path))).toEqual(
        matching,
      );
      expect(matching[0]).toContain(`header of ${file.path}`);
      expect(prompts.filter((prompt) => prompt.includes(`header of ${file.path}`))).toHaveLength(1);
      for (const text of ["Project rules", "Team lessons", "External facts", "obsolete.ts"]) {
        expect(matching[0]).toContain(text);
      }
    }
    for (const category of ["Correctness", "Security", "Design and performance"]) {
      expect(systemPrompt("medium")).toContain(category);
    }
    expect(systemPrompt("medium")).not.toContain("style issues");
    expect(systemPrompt("high")).toContain("style issues");
  });

  test("summary limits large patches while retaining small changes and generated file names", () => {
    const diff = summaryDiff([
      added("bun.lock", "generated content"),
      added("a.ts", "first " + "x".repeat(100_000)),
      added("b.ts", "second " + "y".repeat(100_000)),
      added("z.ts", "export const important = true"),
      { ...added("new.ts", ""), previousPath: "old.ts", status: "renamed", patch: undefined },
      { ...added("gone.ts", ""), status: "removed", patch: "@@ -1 +0,0 @@\n-obsolete" },
    ]);
    expect(diff.length).toBeLessThanOrEqual(40_000);
    expect(diff).toContain("bun.lock");
    expect(diff).not.toContain("generated content");
    expect(diff).toContain("+first");
    expect(diff).toContain("+second");
    expect(diff).toContain("+export const important = true");
    expect(diff).toContain("renamed new.ts (from old.ts)");
    expect(diff).toContain("-obsolete");
  });

  test("summary uses graph impact and tests without source lookups", async () => {
    const layer = Layer.mock(CodeGraph, {
      isIndexed: () => Effect.succeed(true),
      dependents: () => Effect.succeed([{ path: "caller.ts", depth: 1 }]),
      relatedTests: () => Effect.succeed(["user.test.ts"]),
    });
    const impact = await Effect.runPromise(
      summaryImpact(1, [added("user.ts", "export {}")], defaultRepoConfig.codeGraph).pipe(
        Effect.provide(layer),
      ),
    );
    expect(impact.context).toContain("caller.ts");
    expect(impact.tests).toEqual(["user.test.ts"]);
  });

  test("basic summaries prioritize edits within a smaller budget, detailed summaries keep context", () => {
    const file = toChangedFile({
      filename: "settings.ts",
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: `@@ -1 +1,2 @@\n ${"unchanged".repeat(4_000)}\n+enableLogin();`,
    });
    const basic = summaryDiff([file], "basic");
    expect(basic.length).toBeLessThanOrEqual(20_000);
    expect(basic).toContain("+enableLogin();");
    expect(summaryDiff([file], "detailed")).toContain(file.patch ?? "");
  });

  test("a long file list cannot crowd the highest-risk edits out of a basic summary", () => {
    const files = [
      ...Array.from({ length: 600 }, (_, i) => added(`docs/guide-${i}.md`, "docs")),
      added("src/auth/token.ts", "validateToken();"),
    ];
    const summary = summaryDiff(files, "basic");
    expect(summary.length).toBeLessThanOrEqual(20_000);
    expect(summary).toContain("other files");
    expect(summary).toContain("+validateToken();");
    expect(summaryDiff(files, "detailed")).toContain("docs/guide-599.md");
  });

  test("basic summaries skip hidden output fields while detailed ones keep them", async () => {
    const input = { title: "Example", description: "", files: [], context: "" };
    const basic = {
      overview: "Overview",
      bullets: [],
      envVars: [],
      risks: [],
      architecturalImpact: "None",
    };
    const detailed = {
      ...basic,
      changes: [{ area: "API", description: "New route" }],
      testing: "Run tests",
      diagram: "flowchart LR",
    };
    expect(
      await Effect.runPromise(
        generateSummary(
          scriptedLlm(() => basic),
          {
            ...input,
            level: "basic",
          },
        ),
      ),
    ).toEqual({ ...basic, changes: [], testing: "", diagram: "" });
    expect(
      await Effect.runPromise(
        generateSummary(
          scriptedLlm(() => detailed),
          {
            ...input,
            level: "detailed",
          },
        ),
      ),
    ).toEqual(detailed);
  });
});
