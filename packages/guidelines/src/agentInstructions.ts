/**
 * Instruction files written for other AI coding tools. Teams already describe their
 * conventions in these, so reviews pick them up without extra setup.
 */
import { AGENT_INSTRUCTION_NAMES, AGENT_INSTRUCTION_ROOT_FILES } from "@cucabot/contract";
import { dirname, matchesGlob } from "@cucabot/core";

const SCOPED_NAMES: ReadonlySet<string> = new Set(AGENT_INSTRUCTION_NAMES);

/** Repository-wide files and rule folders, matched from the repository root. */
const ROOT_GLOBS: ReadonlyArray<string> = [
  ...AGENT_INSTRUCTION_ROOT_FILES,
  ".github/instructions/**/*.instructions.md",
  ".cursor/rules/**/*.mdc",
  ".cursor/rules/**/*.md",
  ".claude/rules/**/*.md",
  ".windsurf/rules/**/*.md",
];

/** Most characters kept from one agent instruction file; they are often long. */
export const MAX_AGENT_INSTRUCTION_CHARS = 4_000;

/** Pure: true for an instruction file meant for another AI tool. */
export const isAgentInstructionFile = (path: string): boolean => {
  const name = path.split("/").at(-1) ?? path;
  return SCOPED_NAMES.has(name) || ROOT_GLOBS.some((glob) => matchesGlob(glob, path));
};

export interface InstructionScope {
  /** Directory whose files the instructions cover (`""` is the whole repository). */
  readonly directory: string;
  /** Extra file globs from frontmatter (`globs`, `paths`, `applyTo`); empty means all files. */
  readonly globs: ReadonlyArray<string>;
  /** False for rules a tool only loads on request (Cursor rules without globs or alwaysApply). */
  readonly applies: boolean;
}

interface Frontmatter {
  readonly fields: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly body: string;
}

const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, "");

/** Pure: a minimal YAML frontmatter reader for scalar and list values. */
export const parseFrontmatter = (content: string): Frontmatter => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (match === null) {
    return { fields: new Map(), body: content };
  }
  const fields = new Map<string, Array<string>>();
  let current: string | undefined;
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item !== null && current !== undefined) {
      fields.get(current)?.push(unquote(item[1] ?? ""));
      continue;
    }
    const pair = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (pair === null) {
      continue;
    }
    current = pair[1] ?? "";
    const raw = (pair[2] ?? "").trim();
    const values =
      raw === ""
        ? []
        : raw.startsWith("[")
          ? raw
              .replace(/^\[|\]$/g, "")
              .split(",")
              .map(unquote)
          : raw.split(",").map(unquote);
    fields.set(
      current,
      values.filter((value) => value !== ""),
    );
  }
  return { fields, body: content.slice(match[0].length) };
};

const isRootFile = (path: string) => ROOT_GLOBS.some((glob) => matchesGlob(glob, path));

/** Pure: directory an agent instruction file covers before frontmatter globs narrow it. */
export const agentInstructionDirectory = (path: string): string =>
  isRootFile(path) ? "" : dirname(path);

/** Pure: which changes an agent instruction file covers. */
export const instructionScope = (path: string, content: string): InstructionScope => {
  const { fields } = parseFrontmatter(content);
  const globs = [
    ...(fields.get("globs") ?? []),
    ...(fields.get("paths") ?? []),
    ...(fields.get("applyTo") ?? []),
  ];
  const alwaysApply = (fields.get("alwaysApply") ?? [])[0]?.toLowerCase() === "true";
  const isCursorRule = path.startsWith(".cursor/rules/");
  return {
    directory: agentInstructionDirectory(path),
    globs,
    applies: !isCursorRule || alwaysApply || globs.length > 0,
  };
};

/** Pure: instruction text without frontmatter, trimmed to the agent file budget. */
export const agentInstructionText = (content: string): string => {
  const body = parseFrontmatter(content).body.trim();
  return body.length <= MAX_AGENT_INSTRUCTION_CHARS
    ? body
    : `${body.slice(0, MAX_AGENT_INSTRUCTION_CHARS)}\n…(truncated)`;
};

export { agentInstructionCandidates } from "@cucabot/contract";
