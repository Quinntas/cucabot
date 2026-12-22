/** Review status wording shared by GitHub comments, the dashboard, and the CLI. */

export type ReviewVerdict = "ready_to_merge" | "needs_changes";

/** Pure: true when nothing blocks the merge but the review limits left files out. */
export const isPartlyReviewed = (verdict: ReviewVerdict, unreviewedFiles: number): boolean =>
  verdict === "ready_to_merge" && unreviewedFiles > 0;

/** Pure: the status label. A partial review never says the code looks good. */
export const reviewStatusLabel = (verdict: ReviewVerdict, unreviewedFiles: number): string =>
  verdict === "needs_changes"
    ? "Needs Changes"
    : unreviewedFiles > 0
      ? "Partly Reviewed"
      : "Code Looks Good";

/** Pure: true when every file was left out because GitHub sent no diff, so raising limits won't help. */
export const onlyMissingDiffs = (omitted: ReadonlyArray<{ readonly reason: string }>): boolean =>
  omitted.length > 0 && omitted.every((file) => file.reason === "no-diff");

/** Pure: "1 file wasn't reviewed" / "423 files weren't reviewed". */
export const unreviewedFilesLabel = (count: number): string =>
  count === 1 ? "1 file wasn't reviewed" : `${count} files weren't reviewed`;
