import { describe, expect, test } from "bun:test";
import {
  isRuleFile,
  renderGuidelines,
  ruleTitle,
  selectInstructionFiles,
  selectPatternRules,
  selectSharedRules,
} from "../src/index.ts";

describe("guideline selection", () => {
  const files = [
    { path: "REVIEW.md", content: "root rules", source: "auto-detected" as const },
    { path: "frontend/REVIEW.md", content: "frontend rules", source: "auto-detected" as const },
    { path: "backend/REVIEW.md", content: "backend rules", source: "configured" as const },
  ];

  test("directory scoping: root applies always, nested only when touched", () => {
    const applied = selectInstructionFiles(["frontend/app.tsx"], files);
    expect(applied.map((guideline) => guideline.title)).toEqual([
      "REVIEW.md",
      "frontend/REVIEW.md",
    ]);
    expect(applied[1]!.priority).toBeGreaterThan(applied[0]!.priority);
  });

  test("pattern rules match by glob", () => {
    const applied = selectPatternRules(
      ["db/migrations/001.sql", "api/user.proto"],
      [
        { pattern: "**/migrations/*.sql", instructions: "no destructive migrations" },
        { pattern: "*.proto", instructions: "keep field numbers" },
        { pattern: "*.rb", instructions: "ruby" },
      ],
    );
    expect(applied.map((guideline) => guideline.label)).toEqual([
      "Files matching `**/migrations/*.sql`",
      "Files matching `*.proto`",
    ]);
  });

  test("shared rules: owner always, excluded never, picks ranked by relevance", () => {
    const applied = selectSharedRules(
      [
        { path: "a.md", title: "Logging", content: "always use structured logging", mode: "owner" },
        { path: "b.md", title: "SQL", content: "parameterize every sql query", mode: "pick" },
        { path: "c.md", title: "Hidden", content: "sql query sql query", mode: "excluded" },
        { path: "d.md", title: "Kotlin", content: "coroutines scopes", mode: "pick" },
      ],
      ["src/db/query.ts"],
      "+ const rows = await sql.query(`select * from users where id = ${id}`)",
    );
    expect(applied.map((guideline) => guideline.title)).toEqual(["Logging", "SQL"]);
  });

  test("render orders by priority", () => {
    const text = renderGuidelines([
      { label: "x", title: "deep", content: "deep", priority: 12 },
      { label: "x", title: "root", content: "root", priority: 10 },
    ]);
    expect(text.indexOf("root")).toBeLessThan(text.indexOf("deep"));
  });

  test("rule file detection and titles", () => {
    expect(isRuleFile("rules/sql-safety.md")).toBe(true);
    expect(isRuleFile("rules/SECURITY.md")).toBe(false);
    expect(isRuleFile("rules/README.md")).toBe(false);
    expect(isRuleFile("rules/code.ts")).toBe(false);
    expect(ruleTitle("rules/a.md", "intro\n# Use Result types\nbody")).toBe("Use Result types");
    expect(ruleTitle("rules/naming.mdx", "no heading")).toBe("naming");
  });
});
