import { describe, expect, test } from "bun:test";
import { toChangedFile } from "@cucabot/github";
import {
  buildResolveContext,
  edgesFor,
  emptyContext,
  extractEnclosingItems,
  filterContextForFiles,
  needsFullReparse,
  renderBatchContext,
  renderContext,
  resolveImport,
  sliceLines,
} from "../src/index.ts";

describe("context", () => {
  test("sliceLines numbers lines", () => {
    expect(sliceLines("a\nb\nc\nd", 2, 3)).toBe("2|b\n3|c");
  });

  test("renderContext omits empty sections", () => {
    expect(renderContext({ changedSymbols: [], items: [], dependents: [], tests: [] })).toBe("");
    const rendered = renderContext({
      changedSymbols: [],
      items: [],
      dependents: [{ path: "src/app.ts", depth: 1 }],
      tests: ["src/app.test.ts"],
    });
    expect(rendered).toContain("## Impacted files");
    expect(rendered).toContain("- src/app.test.ts");
  });

  test("batch context removes only exact overlaps and marks gaps in source excerpts", () => {
    const file = toChangedFile({
      filename: "a.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
      patch: "@@ -2,2 +2,2 @@\n guard();\n-old();\n+changed();",
    });
    const source = "start();\nguard();\nchanged();\nfinish();";
    const item = {
      kind: "enclosing" as const,
      title: "function",
      path: "a.ts",
      startLine: 1,
      endLine: 4,
      snippet: sliceLines(source, 1, 4),
    };
    const context = {
      ...emptyContext,
      items: [
        item,
        { ...item, startLine: 3, snippet: sliceLines(source, 3, 4) },
        { ...item, path: "b.ts" },
        { ...item, snippet: sliceLines("different();", 1, 1), endLine: 1 },
      ],
    };
    const compact = renderBatchContext(context, [file]);
    expect(compact).toContain("start();\n…\n4| finish();");
    expect(compact).not.toContain("function — a.ts:3");
    expect(compact.match(/finish\(\);/g)).toHaveLength(2);
    expect(compact.match(/changed\(\);/g)).toHaveLength(1);
    expect(compact).toContain("different();");
    expect(renderBatchContext(context, [])).toContain("guard();\nchanged();");
    expect(renderContext(context)).toContain("3|changed();");
  });

  test("extractEnclosingItems captures file header and enclosing symbols", () => {
    const source = [
      'import { db } from "./db";',
      'import { auth } from "./auth";',
      "",
      "export function handleRequest(userId: string) {",
      "  if (!userId) return null;",
      "  const ok = auth(userId);",
      "  if (!ok) return null;",
      "  const x = 1;",
      "  const y = 2;",
      "  const z = 3;",
      "  return db.query(userId);",
      "}",
    ].join("\n");
    const items = extractEnclosingItems(
      "src/handler.ts",
      source,
      [{ start: 11, end: 11 }],
      [
        {
          path: "src/handler.ts",
          name: "handleRequest",
          kind: "function",
          parent: null,
          startLine: 4,
          endLine: 12,
          exported: true,
          signature: "export function handleRequest(userId: string) {",
        },
      ],
    );
    expect(items.some((item) => item.title.includes("imports"))).toBe(true);
    expect(items.some((item) => item.title.includes("handleRequest"))).toBe(true);
  });

  test("filterContextForFiles scopes items to batch paths", () => {
    const full = {
      changedSymbols: [
        {
          path: "a.ts",
          name: "foo",
          kind: "function" as const,
          parent: null,
          startLine: 1,
          endLine: 5,
          exported: true,
          signature: "function foo()",
        },
        {
          path: "b.ts",
          name: "bar",
          kind: "function" as const,
          parent: null,
          startLine: 1,
          endLine: 5,
          exported: true,
          signature: "function bar()",
        },
      ],
      items: [
        {
          kind: "definition" as const,
          path: "helper.ts",
          startLine: 1,
          endLine: 5,
          title: "Definition of helper",
          snippet: "export function helper() {}",
          relatedTo: ["a.ts"],
        },
        {
          kind: "definition" as const,
          path: "other.ts",
          startLine: 1,
          endLine: 5,
          title: "Definition of other",
          snippet: "export function other() {}",
          relatedTo: ["b.ts"],
        },
      ],
      dependents: [],
      tests: [],
    };
    const filtered = filterContextForFiles(full, new Set(["a.ts"]));
    expect(filtered.changedSymbols.map((s) => s.name)).toEqual(["foo"]);
    expect(filtered.items.map((item) => item.path)).toEqual(["helper.ts"]);
  });
});

describe("import resolution with tsconfig paths and workspace packages", () => {
  test("resolves tsconfig paths, package #imports, and workspace package names", () => {
    const files = new Set([
      "packages/review/src/index.ts",
      "packages/review/src/plan.ts",
      "apps/web/src/components/page.tsx",
      "apps/web/src/routes/home.tsx",
      "src/utils/format.ts",
      "src/app.ts",
    ]);
    const configs = new Map<string, string>([
      [
        "tsconfig.json",
        JSON.stringify({
          compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } },
        }),
      ],
      [
        "packages/review/package.json",
        JSON.stringify({ name: "@cucabot/review", exports: { ".": "./src/index.ts" } }),
      ],
      [
        "apps/web/package.json",
        JSON.stringify({
          name: "@cucabot/web",
          imports: { "#components/*": "./src/components/*" },
        }),
      ],
    ]);
    const ctx = buildResolveContext(configs, files);
    expect(resolveImport("typescript", "src/app.ts", "@/utils/format", files, ctx)).toBe(
      "src/utils/format.ts",
    );
    expect(
      resolveImport("typescript", "apps/web/src/routes/home.tsx", "@cucabot/review", files, ctx),
    ).toBe("packages/review/src/index.ts");
    expect(
      resolveImport("tsx", "apps/web/src/routes/home.tsx", "#components/page", files, ctx),
    ).toBe("apps/web/src/components/page.tsx");

    const commentedTsconfig = [
      "{",
      "  /* compiler options */",
      '  "compilerOptions": {',
      '    "baseUrl": ".",',
      '    "paths": { "@/*": ["src/*"] }, // path alias with /* inside string',
      "  },",
      '  "include": ["src/**/*.ts"], /* trailing glob contains */',
      "}",
    ].join("\n");
    const commentedCtx = buildResolveContext(
      new Map([["tsconfig.json", commentedTsconfig]]),
      files,
    );
    expect(resolveImport("typescript", "src/app.ts", "@/utils/format", files, commentedCtx)).toBe(
      "src/utils/format.ts",
    );
  });

  test("needsFullReparse invalidates existing edges on full reindex or config changes", () => {
    expect(needsFullReparse(false, ["src/a.ts"], [])).toBe(true);
    expect(needsFullReparse(true, ["src/a.ts"], [])).toBe(false);
    expect(needsFullReparse(true, ["tsconfig.json"], [])).toBe(true);
    expect(needsFullReparse(true, ["packages/web/tsconfig.app.json"], [])).toBe(true);
    expect(needsFullReparse(true, [], ["packages/review/package.json"])).toBe(true);
    expect(needsFullReparse(true, ["node_modules/pkg/package.json"], [])).toBe(false);
  });
});

describe("edges", () => {
  test("test files produce test edges for resolved imports", () => {
    const edges = edgesFor(
      "src/app.test.ts",
      "typescript",
      {
        symbols: [],
        imports: [
          { name: "./app", line: 1 },
          { name: "bun:test", line: 2 },
        ],
        calls: [{ name: "run", line: 3, fromSymbol: null }],
        extends: [],
      },
      new Set(["src/app.ts", "src/app.test.ts"]),
    );
    expect(edges.map((edge) => [edge.kind, edge.toName, edge.toPath])).toEqual([
      ["import", "./app", "src/app.ts"],
      ["test", "./app", "src/app.ts"],
      ["import", "bun:test", null],
      ["call", "run", null],
    ]);
  });
});
