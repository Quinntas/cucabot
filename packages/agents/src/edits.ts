import { Result, Schema } from "effect";

export const SearchReplace = Schema.Struct({
  search: Schema.String.annotate({
    description:
      "Exact, unique snippet copied verbatim from the current file (include enough lines)",
  }),
  replace: Schema.String,
});
export type SearchReplace = typeof SearchReplace.Type;

export const FileEdit = Schema.Struct({
  path: Schema.String,
  edits: Schema.Array(SearchReplace),
});
export type FileEdit = typeof FileEdit.Type;

const occurrences = (haystack: string, needle: string): number =>
  needle === "" ? 0 : haystack.split(needle).length - 1;

/** Pure: applies search/replace edits; every search must match exactly once. */
export const applyEdits = (
  content: string,
  edits: ReadonlyArray<SearchReplace>,
): Result.Result<string, string> =>
  edits.reduce<Result.Result<string, string>>(
    (current, edit, index) =>
      Result.flatMap(current, (text) => {
        const count = occurrences(text, edit.search);
        return count === 1
          ? Result.succeed(text.replace(edit.search, () => edit.replace))
          : Result.fail(`edit ${index + 1} matched ${count} times (expected exactly once)`);
      }),
    Result.succeed(content),
  );

export interface FileChangeResult {
  readonly path: string;
  readonly content: string;
}

/** Pure: applies edits across files, collecting every failure. */
export const applyFileEdits = (
  originals: ReadonlyMap<string, string>,
  edits: ReadonlyArray<FileEdit>,
): Result.Result<ReadonlyArray<FileChangeResult>, ReadonlyArray<string>> => {
  const results = edits.map((edit) => {
    const original = originals.get(edit.path);
    return original === undefined
      ? Result.fail(`${edit.path}: file was not provided to the model`)
      : Result.mapBoth(applyEdits(original, edit.edits), {
          onFailure: (error) => `${edit.path}: ${error}`,
          onSuccess: (content) => ({ path: edit.path, content }),
        });
  });
  const failures = results.flatMap((result) => (Result.isFailure(result) ? [result.failure] : []));
  return failures.length > 0
    ? Result.fail(failures)
    : Result.succeed(
        results
          .flatMap((result) => (Result.isSuccess(result) ? [result.success] : []))
          .filter((change) => change.content !== originals.get(change.path)),
      );
};

/** Pure: renders files with line numbers for prompts. */
export const renderFiles = (files: ReadonlyMap<string, string>): string =>
  [...files.entries()]
    .map(
      ([path, content]) =>
        `### ${path}\n\`\`\`\n${content
          .split("\n")
          .map((line, index) => `${String(index + 1).padStart(4)} | ${line}`)
          .join("\n")}\n\`\`\``,
    )
    .join("\n\n");
