import { describe, expect, test } from "bun:test";
import {
  agentInstructionCandidates,
  agentInstructionText,
  instructionScope,
  isAgentInstructionFile,
  MAX_AGENT_INSTRUCTION_CHARS,
  parseFrontmatter,
  selectInstructionFiles,
} from "../src/index.ts";

const file = (path: string, content: string) => ({
  path,
  content,
  source: "auto-detected" as const,
});

describe("agent instruction files", () => {
  test("recognizes other AI tools' instruction files", () => {
    for (const path of [
      "AGENTS.md",
      "apps/web/CLAUDE.md",
      "GEMINI.md",
      ".cursorrules",
      ".github/copilot-instructions.md",
      ".github/instructions/api.instructions.md",
      ".cursor/rules/react.mdc",
      ".claude/rules/testing.md",
    ]) {
      expect(isAgentInstructionFile(path)).toBe(true);
    }
    expect(isAgentInstructionFile("REVIEW.md")).toBe(false);
    expect(isAgentInstructionFile("docs/agents.md")).toBe(false);
  });

  test("reads scalar, inline-list and block-list frontmatter", () => {
    const parsed = parseFrontmatter(
      '---\nglobs: "src/**/*.ts", lib/**\npaths:\n  - "api/**"\nalwaysApply: false\n---\n# Body',
    );
    expect(parsed.fields.get("globs")).toEqual(["src/**/*.ts", "lib/**"]);
    expect(parsed.fields.get("paths")).toEqual(["api/**"]);
    expect(parsed.body).toBe("# Body");
  });

  test("rule folders cover the whole repo, narrowed by their globs", () => {
    expect(instructionScope(".cursor/rules/ts.mdc", "---\nglobs: **/*.ts\n---\nUse zod")).toEqual({
      directory: "",
      globs: ["**/*.ts"],
      applies: true,
    });
    // Cursor loads rules without globs or alwaysApply only on request.
    expect(instructionScope(".cursor/rules/misc.mdc", "Be nice").applies).toBe(false);
    expect(instructionScope("pkg/AGENTS.md", "Rules").directory).toBe("pkg");
  });

  test("selection honors directories, globs, and ranks below REVIEW.md", () => {
    const files = [
      file("REVIEW.md", "review rules"),
      file("AGENTS.md", "agent rules"),
      file("server/AGENTS.md", "server rules"),
      file(".github/copilot-instructions.md", "copilot rules"),
      file(".cursor/rules/sql.mdc", "---\nglobs: **/*.sql\n---\nNo DROP TABLE"),
    ];
    const applied = selectInstructionFiles(["web/app.ts"], files);
    expect(applied.map((item) => item.title).toSorted()).toEqual([
      ".github/copilot-instructions.md",
      "AGENTS.md",
      "REVIEW.md",
    ]);
    const review = applied.find((item) => item.title === "REVIEW.md");
    const agents = applied.find((item) => item.title === "AGENTS.md");
    expect(agents?.label).toBe("Agent instructions");
    expect(review!.priority).toBeGreaterThan(agents!.priority);

    const sql = selectInstructionFiles(["db/001.sql"], files).find(
      (item) => item.title === ".cursor/rules/sql.mdc",
    );
    expect(sql?.content).toBe("No DROP TABLE");
  });

  test("long agent files are trimmed", () => {
    const text = agentInstructionText("x".repeat(MAX_AGENT_INSTRUCTION_CHARS + 50));
    expect(text.length).toBeLessThan(MAX_AGENT_INSTRUCTION_CHARS + 20);
    expect(text.endsWith("(truncated)")).toBe(true);
  });

  test("CLI candidates cover every ancestor directory", () => {
    const candidates = agentInstructionCandidates(["apps/web/src/main.ts"]);
    expect(candidates).toContain("AGENTS.md");
    expect(candidates).toContain("apps/web/CLAUDE.md");
    expect(candidates).toContain("apps/web/src/AGENTS.md");
    expect(candidates).toContain(".github/copilot-instructions.md");
  });
});
