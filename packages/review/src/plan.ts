import type { ReviewSettings } from "@cucabot/config";
import { dirname, estimateTokens, matchesAnyGlob } from "@cucabot/core";
import type { ChangedFile, DiffLine } from "@cucabot/github";

export const BATCH_TOKENS = 24_000;

const GENERATED = [
  "*.lock",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "Cargo.lock",
  "go.sum",
  "poetry.lock",
  "*.min.js",
  "*.min.css",
  "*.map",
  "*.snap",
  "*.svg",
  "*.png",
  "*.jpg",
  "*.gif",
  "*.ico",
  "*.pdf",
  "**/dist/**",
  "**/vendor/**",
  "**/node_modules/**",
  "**/__generated__/**",
  "*.generated.*",
  "*.pb.go",
];

export const isGeneratedFile = (path: string): boolean => matchesAnyGlob(GENERATED, path);

const HIGH_RISK_PATH =
  /(?:^|\/)(?:auth|security|crypto|token|session|permission|rbac|acl|billing|payment|webhook|migration|schema|sql|db|middleware|api|routes?|handlers?|server)\b/i;
const TEST_OR_FIXTURE_PATH =
  /(?:^|\/)(?:__tests__|tests?|specs?|fixtures?|mocks?|stories)\/|\.(?:test|spec|stories)\.[^/]+$/i;
const DOCS_OR_CONFIG_PATH = /\.(?:md|mdx|txt|rst|json|ya?ml|toml|ini|css|scss)$/i;

/** Pure: higher score = reviewed first when limits cap large PRs. */
export const fileRiskScore = (path: string): number => {
  if (HIGH_RISK_PATH.test(path) && !TEST_OR_FIXTURE_PATH.test(path)) {
    return 3;
  }
  if (TEST_OR_FIXTURE_PATH.test(path)) {
    return 1;
  }
  if (DOCS_OR_CONFIG_PATH.test(path)) {
    return 0;
  }
  return 2;
};

/** Pure: keeps files worth reviewing, honouring `skipFiles` and generated-file defaults. */
export const reviewableFiles = (
  files: ReadonlyArray<ChangedFile>,
  settings: ReviewSettings,
): ReadonlyArray<ChangedFile> =>
  files
    .filter(
      (file) => file.status !== "removed" && file.patch !== undefined && file.hunks.length > 0,
    )
    .filter(
      (file) => !isGeneratedFile(file.path) && !matchesAnyGlob(settings.skipFiles, file.path),
    );

/** Pure: paths of non-generated files deleted in this PR (surfaced to the reviewer for dangling-reference checks). */
export const removedFiles = (
  files: ReadonlyArray<ChangedFile>,
  settings: ReviewSettings,
): ReadonlyArray<string> =>
  files
    .filter((file) => file.status === "removed")
    .filter((file) => !isGeneratedFile(file.path) && !matchesAnyGlob(settings.skipFiles, file.path))
    .map((file) => file.path);

/**
 * Pure: every path other code may import a changed file by, whether or not it has a diff to
 * review. The code graph describes the default branch, which knows a renamed file by its old path.
 */
export const impactPaths = (
  files: ReadonlyArray<ChangedFile>,
  settings: ReviewSettings,
): ReadonlyArray<string> =>
  files
    .filter((file) => !isGeneratedFile(file.path) && !matchesAnyGlob(settings.skipFiles, file.path))
    .flatMap((file) =>
      file.previousPath === undefined ? [file.path] : [file.path, file.previousPath],
    );

/** `max-files` is no longer set, but reviews recorded before the file limit was removed still have it. */
export type OmitReason = "max-files" | "max-file-lines" | "max-total-lines" | "no-diff";

export interface OmittedFile {
  readonly path: string;
  readonly changes: number;
  readonly reason: OmitReason;
}

export interface LimitedFiles {
  readonly files: ReadonlyArray<ChangedFile>;
  readonly omitted: ReadonlyArray<OmittedFile>;
}

/**
 * Pure: files GitHub reports as changed but sends no diff for, usually because the pull
 * request is very large. They can't be reviewed at any limit. Binary files and pure renames have no changed lines.
 */
export const filesWithoutDiff = (
  files: ReadonlyArray<ChangedFile>,
  settings: ReviewSettings,
): ReadonlyArray<OmittedFile> =>
  files
    .filter((file) => file.status !== "removed" && file.patch === undefined && changesOf(file) > 0)
    .filter((file) => !isGeneratedFile(file.path) && !matchesAnyGlob(settings.skipFiles, file.path))
    .map((file) => ({ path: file.path, changes: changesOf(file), reason: "no-diff" }));

const changesOf = (file: ChangedFile) => file.additions + file.deletions;
const within = (limit: number, value: number) => limit === 0 || value <= limit;

/**
 * Pure: applies the size limits for very large pull requests. Higher-risk source
 * files are prioritized ahead of tests and docs when limits would otherwise drop
 * them. Files with more changed lines than `maxFileLines` are skipped, then files
 * are taken while they fit in `maxTotalLines`. A limit of `0` is off.
 */
export const applyReviewLimits = (
  files: ReadonlyArray<ChangedFile>,
  settings: ReviewSettings,
): LimitedFiles => {
  const ordered = files
    .map((file, index) => ({ file, index, risk: fileRiskScore(file.path) }))
    .toSorted((left, right) => right.risk - left.risk || left.index - right.index)
    .map((entry) => entry.file);

  const kept: Array<ChangedFile> = [];
  const omitted: Array<OmittedFile> = [];
  let lines = 0;
  for (const file of ordered) {
    const changes = changesOf(file);
    const reason: OmitReason | undefined = !within(settings.maxFileLines, changes)
      ? "max-file-lines"
      : !within(settings.maxTotalLines, lines + changes)
        ? "max-total-lines"
        : undefined;
    if (reason === undefined) {
      kept.push(file);
      lines += changes;
    } else {
      omitted.push({ path: file.path, changes, reason });
    }
  }
  return { files: kept, omitted };
};

/**
 * Pure: every file of the pull request nobody has reviewed yet. A review of new pushes only
 * looks at the files they touched, so files left out earlier are carried forward until a
 * later review covers them or they leave the pull request.
 */
export const unreviewedFiles = (input: {
  /** All reviewable files of the pull request, not only the ones in this review's scope. */
  readonly files: ReadonlyArray<ChangedFile>;
  readonly reviewed: ReadonlyArray<ChangedFile>;
  readonly omitted: ReadonlyArray<OmittedFile>;
  /** What the previous review of this pull request left out. */
  readonly earlier: ReadonlyArray<OmittedFile>;
  readonly settings: ReviewSettings;
}): ReadonlyArray<OmittedFile> => {
  const settled = new Set([...input.reviewed, ...input.omitted].map((file) => file.path));
  const earlier = new Map(input.earlier.map((file) => [file.path, file.reason]));
  return [
    ...input.omitted,
    ...input.files.flatMap((file): ReadonlyArray<OmittedFile> => {
      if (settled.has(file.path)) {
        return [];
      }
      const changes = changesOf(file);
      // A file this large was never reviewed, even when no earlier review was recorded.
      const reason = within(input.settings.maxFileLines, changes)
        ? earlier.get(file.path)
        : "max-file-lines";
      return reason === undefined ? [] : [{ path: file.path, changes, reason }];
    }),
  ];
};

const clusterKey = (path: string): string => {
  const dir = dirname(path);
  // Co-locate `packages/foo/test/bar.test.ts` with `packages/foo/src/bar.ts` so implementation & tests share a batch.
  const normalizedDir = dir
    .replace(/(?:^|\/)(?:src|__tests__|tests?)(?:\/|$)/g, "/")
    .replaceAll(/\/+/g, "/")
    .replace(/^\/|\/$/g, "");
  const baseName = (path.split("/").at(-1) ?? path).replace(
    /\.(?:test|spec|stories)\.[^.]+$|\.[^.]+$/,
    "",
  );
  return `${normalizedDir}::${baseName}`;
};

// Only consider paired minified replacements in scripts larger than a batch.
const minifiedLine = (text: string): boolean =>
  text.length > 4_096 &&
  ((text.slice(0, 2_048) + text.slice(-2_048)).match(/[;{}]/g)?.length ?? 0) >= 40;

// Match exact, ordered spans. Retain both sides of every edit, including
// deleted guards, and enough surrounding text to locate it in the new code.
const bundleDelta = (before: string, after: string): readonly [string, string] => {
  const width = 16;
  const anchors = new Map<string, number>();
  for (let i = 0; i + width <= before.length; i += 4) {
    const anchor = before.slice(i, i + width);
    anchors.set(anchor, anchors.has(anchor) ? -1 : i);
  }
  const removed: Array<string> = [];
  const added: Array<string> = [];
  let oldEnd = 0;
  let newEnd = 0;
  for (let i = 0; i + width <= after.length; i++) {
    const start = anchors.get(after.slice(i, i + width));
    if (start === undefined || start < oldEnd) continue;
    // A common short identifier sequence can recur much later in a bundle.
    // Require a longer exact match before jumping to a distant offset.
    if (
      Math.abs(start - oldEnd - (i - newEnd)) > 64 &&
      before.slice(start, start + 64) !== after.slice(i, i + 64)
    )
      continue;
    // Extend backwards to cover the gap between sampled anchors.
    let back = 0;
    while (
      start - back > oldEnd &&
      i - back > newEnd &&
      before[start - back - 1] === after[i - back - 1]
    )
      back++;
    removed.push(before.slice(Math.max(0, oldEnd - 2), start - back + 2), "…");
    added.push(after.slice(Math.max(0, newEnd - 7), i - back + 7), "…");
    oldEnd = start + width;
    i += width;
    while (i < after.length && after[i] === before[oldEnd]) {
      i++;
      oldEnd++;
    }
    newEnd = i;
    i--;
  }
  if (added.length === 0) return [before, after];
  return [
    "[… = unchanged] " + removed.join("") + before.slice(oldEnd - 2),
    "[… = unchanged] " + added.join("") + after.slice(newEnd - 7),
  ];
};

/** Keep short edits numbered individually. Bound the distance to a line anchor
 * on long runs without repeating a number and marker on every source line. */
const renderAdditions = (added: ReadonlyArray<DiffLine>, output: Array<string>) => {
  for (let i = 0; i < added.length; i += 16) {
    const block = added.slice(i, i + 16);
    if (block.length < 4) {
      for (const line of block) output.push(`${line.newLine}+${line.content}`);
    } else {
      output.push(`+${block[0]?.newLine}-${block.at(-1)?.newLine}`);
      for (const line of block) output.push(line.content);
    }
  }
};

/** Compact review-only diff. The original patch remains available to scanners and verification. */
export const reviewDiff = (file: ChangedFile): string => {
  const oversizedScript =
    /\.(?:[cm]?js|css)$/i.test(file.path) && estimateTokens(file.patch ?? "") > BATCH_TOKENS;
  const lines = [
    `File: ${file.path}${file.previousPath === undefined ? "" : ` (renamed from ${file.previousPath})`}`,
  ];
  for (const hunk of file.hunks) {
    const scope = hunk.header.replace(/^@@ -[\d,]+ \+[\d,]+ @@/, "");
    // An addition-only hunk already starts with its exact new-side line number.
    if (scope !== "" || hunk.lines.some((line) => line.kind !== "add")) {
      lines.push(`@@${hunk.newStart}${scope}`);
    }
    for (let i = 0; i < hunk.lines.length;) {
      const line = hunk.lines[i];
      if (!line) break;
      if (line.kind === "context") {
        lines.push(` ${line.content}`);
        i++;
        continue;
      }
      const start = i;
      while (hunk.lines[i]?.kind === "delete") i++;
      const deleted = hunk.lines.slice(start, i);
      const split = i;
      while (hunk.lines[i]?.kind === "add") i++;
      const added = hunk.lines.slice(split, i);
      for (const [index, old] of deleted.entries()) {
        const replacement = added[index];
        if (
          oversizedScript &&
          replacement &&
          minifiedLine(old.content) &&
          minifiedLine(replacement.content)
        ) {
          const [before, after] = bundleDelta(old.content, replacement.content);
          lines.push(`-${before}`);
          added[index] = { ...replacement, content: after };
        } else lines.push(`-${old.content}`);
      }
      renderAdditions(added, lines);
    }
  }
  return lines.join("\n");
};

/**
 * Pure: clusters related files (same directory / module / matching test file) and
 * groups them into batches whose rendered diff fits a token budget.
 */
export const batchFiles = <T extends ChangedFile>(
  files: ReadonlyArray<T>,
  budgetTokens: number,
  render: (file: T) => string = reviewDiff,
): ReadonlyArray<ReadonlyArray<T>> => {
  const clustered = files
    .map((file, index) => ({ file, index, key: clusterKey(file.path) }))
    .toSorted((left, right) => left.key.localeCompare(right.key) || left.index - right.index)
    .map((entry) => entry.file);

  const batches: Array<Array<T>> = [];
  let used = 0;
  for (const file of clustered) {
    const cost = estimateTokens(render(file));
    const last = batches.at(-1);
    if (last === undefined || used + cost > budgetTokens) {
      batches.push([file]);
      used = cost;
    } else {
      last.push(file);
      used += cost;
    }
  }
  return batches;
};

export const addedText = (files: ReadonlyArray<ChangedFile>): string =>
  files
    .flatMap((file) =>
      file.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.kind === "add")),
    )
    .map((line) => line.content)
    .join("\n");
