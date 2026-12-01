import type { ReviewSettings } from "@cucabot/config";
import { estimateTokens, matchesAnyGlob } from "@cucabot/core";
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

/** Pure: keeps files worth reviewing, honouring `skipFiles` and generated-file defaults. */
export const reviewableFiles = (
  files: ReadonlyArray<ChangedFile>,
  settings: ReviewSettings,
): ReadonlyArray<ChangedFile> =>
  files
    .filter(
      (file) => file.status !== "removed" && file.patch !== undefined && file.hunks.length > 0,
    )
    .filter((file) => !matchesAnyGlob([...GENERATED, ...settings.skipFiles], file.path))
    .slice(0, settings.maxFiles);

/** Pure: groups files into batches whose rendered diff fits a token budget. */
export const batchFiles = (
  files: ReadonlyArray<ChangedFile>,
  budgetTokens: number,
): ReadonlyArray<ReadonlyArray<ChangedFile>> =>
  files.reduce<ReadonlyArray<ReadonlyArray<ChangedFile>>>((batches, file) => {
    const cost = estimateTokens(renderNumberedDiff(file));
    const last = batches.at(-1);
    const lastCost =
      last?.reduce((sum, item) => sum + estimateTokens(renderNumberedDiff(item)), 0) ?? 0;
    return last !== undefined && lastCost + cost <= budgetTokens
      ? batches.slice(0, -1).concat([last.concat(file)])
      : batches.concat([[file]]);
  }, []);

export const addedText = (files: ReadonlyArray<ChangedFile>): string =>
  files
    .flatMap((file) =>
      file.hunks.flatMap((hunk) => hunk.lines.filter((line) => line.kind === "add")),
    )
    .map((line) => line.content)
    .join("\n");
