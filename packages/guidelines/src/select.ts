import { dirname, isWithinDirectory, matchesGlob, similarity, truncate } from "@cucabot/core";
import type { PatternInstruction } from "@cucabot/config";
import {
  agentInstructionText,
  instructionScope,
  isAgentInstructionFile,
} from "./agentInstructions.ts";

export interface InstructionFile {
  readonly path: string;
  readonly content: string;
  readonly source: "configured" | "auto-detected";
}

export interface SharedRule {
  readonly path: string;
  readonly title: string;
  readonly content: string;
  readonly mode: "pick" | "owner" | "excluded";
}

export interface RepoGuideline {
  readonly id: string;
  readonly repoId: number | null;
  readonly title: string;
  readonly pathGlob: string | null;
  readonly content: string;
  readonly enabled: boolean;
  readonly updatedAt: Date;
}

export interface AppliedGuideline {
  readonly label: string;
  readonly title: string;
  readonly content: string;
  /** Higher wins on conflict (deeper directories, then patterns, then dashboard rules, then shared rules). */
  readonly priority: number;
}

export const selectRepoGuidelines = (
  changedPaths: ReadonlyArray<string>,
  guidelines: ReadonlyArray<RepoGuideline>,
): ReadonlyArray<AppliedGuideline> =>
  guidelines
    .filter(
      (guideline) =>
        guideline.enabled &&
        (guideline.pathGlob === null ||
          guideline.pathGlob.trim() === "" ||
          changedPaths.some((path) => matchesGlob(guideline.pathGlob ?? "", path))),
    )
    .map((guideline) => ({
      label:
        guideline.repoId === null
          ? guideline.pathGlob
            ? `Org guideline (\`${guideline.pathGlob}\`)`
            : "Org guideline"
          : guideline.pathGlob
            ? `Repo guideline (\`${guideline.pathGlob}\`)`
            : "Repo guideline",
      title: guideline.title,
      content: guideline.content,
      priority: guideline.repoId === null ? 5 : 50,
    }));

export const MAX_SHARED_RULES_PER_REVIEW = 12;
const MAX_GUIDELINE_CHARS = 12_000;

const depth = (directory: string) => (directory === "" ? 0 : directory.split("/").length);

const appliesTo = (file: InstructionFile, path: string): boolean => {
  if (!isAgentInstructionFile(file.path)) {
    return isWithinDirectory(dirname(file.path), path);
  }
  const scope = instructionScope(file.path, file.content);
  if (!scope.applies || !isWithinDirectory(scope.directory, path)) {
    return false;
  }
  return scope.globs.length === 0 || scope.globs.some((glob) => matchesGlob(glob, path));
};

/**
 * Directory-scoped instruction files apply when the PR touches a file inside their
 * directory. Agent instruction files (`AGENTS.md`, Cursor rules, …) also honor their
 * frontmatter globs, and rank just below a `REVIEW.md` at the same depth.
 */
export const selectInstructionFiles = (
  changedPaths: ReadonlyArray<string>,
  files: ReadonlyArray<InstructionFile>,
): ReadonlyArray<AppliedGuideline> =>
  files
    .filter((file) => changedPaths.some((path) => appliesTo(file, path)))
    .map((file) => {
      const agent = isAgentInstructionFile(file.path);
      const directory = agent
        ? instructionScope(file.path, file.content).directory
        : dirname(file.path);
      return {
        label: agent
          ? "Agent instructions"
          : file.source === "auto-detected"
            ? "Auto-detected"
            : "Configured",
        title: file.path,
        content: agent ? agentInstructionText(file.content) : file.content,
        priority: 10 + depth(directory) - (agent ? 0.5 : 0),
      };
    });

export const selectPatternRules = (
  changedPaths: ReadonlyArray<string>,
  patterns: ReadonlyArray<PatternInstruction>,
): ReadonlyArray<AppliedGuideline> =>
  patterns
    .filter((rule) => changedPaths.some((path) => matchesGlob(rule.pattern, path)))
    .map((rule) => ({
      label: `Files matching \`${rule.pattern}\``,
      title: rule.pattern,
      content: rule.instructions,
      priority: 100,
    }));

/** Owner-pinned rules always apply; the rest are ranked by relevance to the change. */
export const selectSharedRules = (
  rules: ReadonlyArray<SharedRule>,
  changedPaths: ReadonlyArray<string>,
  diffText: string,
  limit = MAX_SHARED_RULES_PER_REVIEW,
): ReadonlyArray<AppliedGuideline> => {
  const haystack = `${changedPaths.join(" ")} ${truncate(diffText, 20_000)}`;
  const owner = rules.filter((rule) => rule.mode === "owner");
  const picked = rules
    .filter((rule) => rule.mode === "pick")
    .map((rule) => ({ rule, score: similarity(`${rule.title} ${rule.content}`, haystack) }))
    .filter((entry) => entry.score > 0.02)
    .toSorted((left, right) => right.score - left.score)
    .map((entry) => entry.rule);
  return [...owner, ...picked].slice(0, limit).map((rule) => ({
    label: rule.mode === "owner" ? "Shared rule (owner)" : "Shared rule (picked)",
    title: rule.title,
    content: rule.content,
    priority: 1,
  }));
};

/** Pure: renders guidelines for the prompt, most specific last so it reads as overriding. */
export const renderGuidelines = (guidelines: ReadonlyArray<AppliedGuideline>): string =>
  truncate(
    guidelines
      .toSorted((left, right) => left.priority - right.priority)
      .map(
        (guideline) => `### ${guideline.title} (${guideline.label})\n${guideline.content.trim()}`,
      )
      .join("\n\n"),
    MAX_GUIDELINE_CHARS,
  );

export const guidelineFooter = (
  guidelines: ReadonlyArray<AppliedGuideline>,
): ReadonlyArray<string> =>
  guidelines.map((guideline) => `${guideline.title} — ${guideline.label}`);

const IGNORED_RULE_FILES =
  /^(readme|changelog|license|code_of_conduct|security|pull_request_template|issue_template)(\.mdx?)?$/i;

export const isRuleFile = (path: string): boolean => {
  const name = path.split("/").at(-1) ?? "";
  return /\.mdx?$/i.test(name) && !IGNORED_RULE_FILES.test(name) && !path.includes(".github/");
};

/** The first `# ` heading is the rule title; falls back to the file name. */
export const ruleTitle = (path: string, content: string): string =>
  /^#\s+(.+)$/m.exec(content)?.[1]?.trim() ??
  (path.split("/").at(-1) ?? path).replace(/\.mdx?$/i, "");
