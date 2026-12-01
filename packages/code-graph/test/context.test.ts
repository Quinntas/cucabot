import { describe, expect, test } from "bun:test";
import { edgesFor, renderContext, sliceLines } from "../src/index.ts";

describe("context", () => {
  test("sliceLines numbers lines", () => {
    expect(sliceLines("a\nb\nc\nd", 2, 3)).toBe("   2 | b\n   3 | c");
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
