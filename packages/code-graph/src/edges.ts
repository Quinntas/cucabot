import type { EdgeKind } from "@cucabot/db";
import type { FileFacts } from "./extract.ts";
import { isTestFile, type LanguageId } from "./languages.ts";
import { type ResolveContext, resolveImport } from "./resolve.ts";

export interface EdgeRecord {
  readonly kind: EdgeKind;
  readonly fromPath: string;
  readonly fromSymbol: string | null;
  readonly toName: string;
  readonly toPath: string | null;
  readonly line: number;
}

/** Pure: converts extracted facts into graph edges, resolving imports against the file set. */
export const edgesFor = (
  path: string,
  language: LanguageId,
  facts: FileFacts,
  files: ReadonlySet<string>,
  resolveContext?: ResolveContext,
): ReadonlyArray<EdgeRecord> => {
  const testFile = isTestFile(path);
  const imports = facts.imports.flatMap((reference): ReadonlyArray<EdgeRecord> => {
    const toPath = resolveImport(language, path, reference.name, files, resolveContext) ?? null;
    const edge: EdgeRecord = {
      kind: "import",
      fromPath: path,
      fromSymbol: null,
      toName: reference.name,
      toPath,
      line: reference.line,
    };
    return testFile && toPath !== null ? [edge, { ...edge, kind: "test" }] : [edge];
  });
  const calls = facts.calls.map((call): EdgeRecord => ({
    kind: "call",
    fromPath: path,
    fromSymbol: call.fromSymbol,
    toName: call.name,
    toPath: null,
    line: call.line,
  }));
  const heritage = facts.extends.map((reference): EdgeRecord => ({
    kind: "extends",
    fromPath: path,
    fromSymbol: null,
    toName: reference.name,
    toPath: null,
    line: reference.line,
  }));
  return [...imports, ...calls, ...heritage];
};
