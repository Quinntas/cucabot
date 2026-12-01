export type DiffLineKind = "add" | "delete" | "context";

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly content: string;
  /** Line number on the new side (undefined for deletions). */
  readonly newLine: number | undefined;
  /** Line number on the old side (undefined for additions). */
  readonly oldLine: number | undefined;
}

export interface Hunk {
  readonly oldStart: number;
  readonly newStart: number;
  readonly header: string;
  readonly lines: ReadonlyArray<DiffLine>;
}

export interface ChangedFile {
  readonly path: string;
  readonly previousPath: string | undefined;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly patch: string | undefined;
  readonly hunks: ReadonlyArray<Hunk>;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

interface ParseState {
  readonly hunks: ReadonlyArray<Hunk>;
  readonly oldLine: number;
  readonly newLine: number;
}

const appendLine = (state: ParseState, line: DiffLine, next: Partial<ParseState>): ParseState => {
  const current = state.hunks.at(-1);
  if (current === undefined) {
    return state;
  }
  return {
    ...state,
    ...next,
    hunks: [...state.hunks.slice(0, -1), { ...current, lines: [...current.lines, line] }],
  };
};

/** Parses a GitHub file `patch` (unified diff hunks without file headers). */
export const parsePatch = (patch: string): ReadonlyArray<Hunk> =>
  patch.split("\n").reduce<ParseState>(
    (state, raw) => {
      const header = HUNK_HEADER.exec(raw);
      if (header !== null) {
        const oldStart = Number(header[1]);
        const newStart = Number(header[2]);
        return {
          hunks: [...state.hunks, { oldStart, newStart, header: raw, lines: [] }],
          oldLine: oldStart,
          newLine: newStart,
        };
      }
      if (raw.startsWith("\\")) {
        return state;
      }
      if (raw.startsWith("+")) {
        return appendLine(
          state,
          { kind: "add", content: raw.slice(1), newLine: state.newLine, oldLine: undefined },
          { newLine: state.newLine + 1 },
        );
      }
      if (raw.startsWith("-")) {
        return appendLine(
          state,
          { kind: "delete", content: raw.slice(1), newLine: undefined, oldLine: state.oldLine },
          { oldLine: state.oldLine + 1 },
        );
      }
      return appendLine(
        state,
        { kind: "context", content: raw.slice(1), newLine: state.newLine, oldLine: state.oldLine },
        { newLine: state.newLine + 1, oldLine: state.oldLine + 1 },
      );
    },
    { hunks: [], oldLine: 0, newLine: 0 },
  ).hunks;

export const toChangedFile = (file: {
  readonly filename: string;
  readonly previous_filename?: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly patch?: string;
}): ChangedFile => ({
  path: file.filename,
  previousPath: file.previous_filename,
  status: file.status,
  additions: file.additions,
  deletions: file.deletions,
  patch: file.patch,
  hunks: file.patch === undefined ? [] : parsePatch(file.patch),
});

const DIFF_HEADER = /^diff --git a\/(.+?) b\/(.+)$/;

/** Pure: parses a standard multi-file unified `git diff` into `ChangedFile[]`. */
export const parseUnifiedDiff = (raw: string): ReadonlyArray<ChangedFile> => {
  const normalized = raw.replaceAll("\r\n", "\n");
  const sections = normalized.split(/(?=^diff --git )/m).filter((chunk) => chunk.trim() !== "");
  const files: Array<ChangedFile> = [];
  for (const section of sections) {
    const lines = section.split("\n");
    const first = lines[0] ?? "";
    const header = DIFF_HEADER.exec(first);
    if (header === null) {
      continue;
    }
    const oldPath = header[1] ?? "";
    const newPath = header[2] ?? "";
    const isBinary = lines.some((line) => line.startsWith("Binary files "));
    const status = lines.some((line) => line.startsWith("new file mode"))
      ? "added"
      : lines.some((line) => line.startsWith("deleted file mode"))
        ? "removed"
        : lines.some((line) => line.startsWith("rename from "))
          ? "renamed"
          : "modified";
    const firstHunkIndex = lines.findIndex((line) => line.startsWith("@@ "));
    const patch =
      isBinary || firstHunkIndex === -1
        ? undefined
        : lines
            .slice(firstHunkIndex)
            .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ""))
            .join("\n");
    const hunks = patch === undefined ? [] : parsePatch(patch);
    const additions = hunks.reduce(
      (sum, hunk) => sum + hunk.lines.filter((line) => line.kind === "add").length,
      0,
    );
    const deletions = hunks.reduce(
      (sum, hunk) => sum + hunk.lines.filter((line) => line.kind === "delete").length,
      0,
    );
    files.push({
      path: newPath,
      previousPath: status === "renamed" ? oldPath : undefined,
      status,
      additions,
      deletions,
      patch,
      hunks,
    });
  }
  return files;
};

/** New-side line numbers that GitHub accepts for review comments (added + context). */
export const commentableLines = (file: ChangedFile): ReadonlySet<number> =>
  new Set(
    file.hunks.flatMap((hunk) =>
      hunk.lines.flatMap((line) => (line.newLine === undefined ? [] : [line.newLine])),
    ),
  );

export const addedLines = (
  file: ChangedFile,
): ReadonlyArray<{ readonly line: number; readonly content: string }> =>
  file.hunks.flatMap((hunk) =>
    hunk.lines.flatMap((line) =>
      line.kind === "add" && line.newLine !== undefined
        ? [{ line: line.newLine, content: line.content }]
        : [],
    ),
  );

export const changedLineRanges = (
  file: ChangedFile,
): ReadonlyArray<{ readonly start: number; readonly end: number }> =>
  file.hunks.map((hunk) => {
    const lines = hunk.lines.flatMap((line) => (line.newLine === undefined ? [] : [line.newLine]));
    return { start: Math.min(...lines, hunk.newStart), end: Math.max(...lines, hunk.newStart) };
  });

/** Renders a file diff with explicit new-side line numbers, which helps models cite lines. */
export const renderNumberedDiff = (file: ChangedFile): string =>
  [
    `File: ${file.path}${file.previousPath === undefined ? "" : ` (renamed from ${file.previousPath})`}`,
    ...file.hunks.flatMap((hunk) => [
      hunk.header,
      ...hunk.lines.map((line) => {
        const marker = line.kind === "add" ? "+" : line.kind === "delete" ? "-" : " ";
        const number = line.newLine === undefined ? "    " : String(line.newLine).padStart(4);
        return `${number} ${marker}${line.content}`;
      }),
    ]),
  ].join("\n");
