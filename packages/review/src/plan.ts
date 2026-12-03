import type { ReviewSettings } from "@cucabot/config";
import { dirname, estimateTokens, matchesAnyGlob } from "@cucabot/core";
import { type ChangedFile, renderNumberedDiff } from "@cucabot/github";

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
    .filter((file) => !matchesAnyGlob([...GENERATED, ...settings.skipFiles], file.path));

/** Pure: paths of non-generated files deleted in this PR (surfaced to the reviewer for dangling-reference checks). */
export const removedFiles = (
  files: ReadonlyArray<ChangedFile>,
  settings: ReviewSettings,
): ReadonlyArray<string> =>
  files
    .filter((file) => file.status === "removed")
    .filter((file) => !matchesAnyGlob([...GENERATED, ...settings.skipFiles], file.path))
    .map((file) => file.path);

export type OmitReason = "max-files" | "max-file-lines" | "max-total-lines";

export interface OmittedFile {
  readonly path: string;
  readonly changes: number;
  readonly reason: OmitReason;
}

export interface LimitedFiles {
  readonly files: ReadonlyArray<ChangedFile>;
  readonly omitted: ReadonlyArray<OmittedFile>;
}

const changesOf = (file: ChangedFile) => file.additions + file.deletions;
const within = (limit: number, value: number) => limit === 0 || value <= limit;

/**
 * Pure: applies the size limits for very large pull requests. Higher-risk source
 * files are prioritized ahead of tests and docs when limits would otherwise drop
 * them. Files with more changed lines than `maxFileLines` are skipped, then files
 * are taken until `maxFiles` or `maxTotalLines` is reached. A limit of `0` is off.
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
      : !within(settings.maxFiles, kept.length + 1)
        ? "max-files"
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

/**
 * Pure: clusters related files (same directory / module / matching test file) and
 * groups them into batches whose rendered diff fits a token budget.
 */
export const batchFiles = (
  files: ReadonlyArray<ChangedFile>,
  budgetTokens: number,
): ReadonlyArray<ReadonlyArray<ChangedFile>> => {
  const clustered = files
    .map((file, index) => ({ file, index, key: clusterKey(file.path) }))
    .toSorted((left, right) => left.key.localeCompare(right.key) || left.index - right.index)
    .map((entry) => entry.file);

  return clustered.reduce<ReadonlyArray<ReadonlyArray<ChangedFile>>>((batches, file) => {
    const cost = estimateTokens(renderNumberedDiff(file));
    const last = batches.at(-1);
    const lastCost =
      last?.reduce((sum, item) => sum + estimateTokens(renderNumberedDiff(item)), 0) ?? 0;
    return last !== undefined && lastCost + cost <= budgetTokens
      ? batches.slice(0, -1).concat([last.concat(file)])
      : batches.concat([[file]]);
  }, []);
};

export const addedText = (files: ReadonlyArray<ChangedFile>): string =>
  files
    .flatMap((file) =>
      file.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.kind === "add")),
    )
    .map((line) => line.content)
    .join("\n");
