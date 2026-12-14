/** Instruction files other AI coding tools read, picked up by reviews too. */

/** Directory-scoped files: apply to changes inside the directory that holds them. */
export const AGENT_INSTRUCTION_NAMES: ReadonlyArray<string> = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".cursorrules",
  ".windsurfrules",
];

/** Repository-wide single files read from the root. */
export const AGENT_INSTRUCTION_ROOT_FILES: ReadonlyArray<string> = [
  ".github/copilot-instructions.md",
];

/**
 * Pure: candidate agent instruction paths for a set of changed files, for clients that
 * read the working tree instead of a git tree (the CLI). The server decides which apply.
 */
export const agentInstructionCandidates = (
  changedPaths: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const directories = new Set<string>([""]);
  for (const path of changedPaths) {
    const parts = path.split(/[\\/]+/);
    for (let index = 1; index < parts.length; index += 1) {
      directories.add(parts.slice(0, index).join("/"));
    }
  }
  return [
    ...[...directories].flatMap((directory) =>
      AGENT_INSTRUCTION_NAMES.map((name) => (directory === "" ? name : `${directory}/${name}`)),
    ),
    ...AGENT_INSTRUCTION_ROOT_FILES,
  ];
};
