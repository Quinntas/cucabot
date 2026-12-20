import { estimateTokens, takeWithinBudget } from "@cucabot/core";
import type { DbError } from "@cucabot/db";
import { type ChangedFile, changedLineRanges } from "@cucabot/github";
import { Effect, Option } from "effect";
import { type CallSite, CodeGraph, type GraphSymbol, type LineRange } from "./CodeGraph.ts";

export type ContextKind = "enclosing" | "definition" | "caller";

export interface ContextItem {
  readonly kind: ContextKind;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly title: string;
  readonly snippet: string;
  /** Changed file path(s) this context item supports (used for per-batch slicing). */
  readonly relatedTo?: ReadonlyArray<string>;
}

export interface ReviewContext {
  readonly changedSymbols: ReadonlyArray<GraphSymbol>;
  readonly items: ReadonlyArray<ContextItem>;
  readonly dependents: ReadonlyArray<{ readonly path: string; readonly depth: number }>;
  readonly tests: ReadonlyArray<string>;
}

export const emptyContext: ReviewContext = {
  changedSymbols: [],
  items: [],
  dependents: [],
  tests: [],
};

export interface BuildContextInput<E> {
  readonly repoId: number;
  readonly files: ReadonlyArray<ChangedFile>;
  readonly readFile: (path: string) => Effect.Effect<Option.Option<string>, E>;
  readonly depth: number;
  readonly budgetTokens: number;
}

const MAX_DEFINITION_LINES = 40;
const MAX_ENCLOSING_LINES = 60;
const MAX_HEADER_LINES = 35;
const CALLER_RADIUS = 6;

/** Ubiquitous standard-library / collection method names that create noisy name-only call matches. */
export const NOISY_CALL_NAMES: ReadonlySet<string> = new Set([
  "get",
  "set",
  "has",
  "add",
  "delete",
  "clear",
  "map",
  "flatMap",
  "filter",
  "reduce",
  "forEach",
  "find",
  "some",
  "every",
  "includes",
  "push",
  "pop",
  "shift",
  "unshift",
  "slice",
  "splice",
  "concat",
  "join",
  "split",
  "trim",
  "replace",
  "replaceAll",
  "match",
  "test",
  "exec",
  "startsWith",
  "endsWith",
  "toLowerCase",
  "toUpperCase",
  "toString",
  "valueOf",
  "keys",
  "values",
  "entries",
  "from",
  "of",
  "pipe",
  "then",
  "catch",
  "finally",
  "resolve",
  "reject",
  "log",
  "warn",
  "error",
  "info",
  "debug",
  "len",
  "append",
  "format",
  "close",
  "open",
  "read",
  "write",
  "run",
  "new",
  "init",
]);

const linePrefix = (line: number): string => `${line}|`;

/** Pure: numbered slice of a source file (1-based, inclusive). */
export const sliceLines = (source: string, start: number, end: number): string =>
  source
    .split("\n")
    .slice(Math.max(0, start - 1), Math.max(start, end))
    .map((line, index) => linePrefix(start + index) + line)
    .join("\n");

const inRanges = (ranges: ReadonlyArray<LineRange>, line: number) =>
  ranges.some((range) => line >= range.start && line <= range.end);

const overlapsRanges = (ranges: ReadonlyArray<LineRange>, start: number, end: number) =>
  ranges.some((range) => start <= range.end && end >= range.start);

const uniqueBy = <A>(items: ReadonlyArray<A>, key: (item: A) => string): ReadonlyArray<A> => [
  ...new Map(items.map((item) => [key(item), item])).values(),
];

/** Pure: extracts file header (imports/declarations) and enclosing symbol slices for a changed file. */
export const extractEnclosingItems = (
  path: string,
  source: string,
  ranges: ReadonlyArray<LineRange>,
  symbols: ReadonlyArray<GraphSymbol>,
): ReadonlyArray<ContextItem> => {
  const lines = source.split("\n");
  if (lines.length === 0) {
    return [];
  }
  const items: Array<ContextItem> = [];

  // Include top-of-file imports / type prelude when hunks start further down in the file.
  const firstChanged = Math.min(...ranges.map((r) => r.start));
  if (firstChanged > 8) {
    let headerEnd = 0;
    const scanLimit = Math.min(lines.length, MAX_HEADER_LINES, firstChanged - 1);
    for (let i = 0; i < scanLimit; i++) {
      const trimmed = (lines[i] ?? "").trim();
      if (
        trimmed === "" ||
        trimmed.startsWith("import ") ||
        trimmed.startsWith("from ") ||
        trimmed.startsWith("use ") ||
        trimmed.startsWith("package ") ||
        trimmed.startsWith("export type ") ||
        trimmed.startsWith("export interface ") ||
        trimmed.startsWith("type ") ||
        trimmed.startsWith("interface ") ||
        trimmed.startsWith("const ") ||
        trimmed.startsWith("//") ||
        trimmed.startsWith("/*") ||
        trimmed.startsWith("*") ||
        trimmed.startsWith("}") ||
        trimmed.startsWith(")")
      ) {
        headerEnd = i + 1;
      } else if (headerEnd > 0) {
        break;
      }
    }
    if (headerEnd >= 2) {
      items.push({
        kind: "enclosing",
        path,
        startLine: 1,
        endLine: headerEnd,
        title: `File imports & header`,
        snippet: sliceLines(source, 1, headerEnd),
        relatedTo: [path],
      });
    }
  }

  // Include enclosing symbols around changed hunks so guards/returns/early exits are visible.
  const enclosing = uniqueBy(
    symbols.filter(
      (symbol) =>
        overlapsRanges(ranges, symbol.startLine, symbol.endLine) &&
        symbol.endLine - symbol.startLine >= 4,
    ),
    (symbol) => `${symbol.startLine}:${symbol.endLine}`,
  ).slice(0, 6);

  for (const symbol of enclosing) {
    const start = symbol.startLine;
    const end = Math.min(symbol.endLine, symbol.startLine + MAX_ENCLOSING_LINES);
    // Skip if already covered by the diff ranges alone.
    const coveredStart = ranges.some((r) => r.start <= start && r.end >= end);
    if (coveredStart) {
      continue;
    }
    items.push({
      kind: "enclosing",
      path,
      startLine: start,
      endLine: end,
      title: `Enclosing ${symbol.kind} ${symbol.parent === null ? "" : `${symbol.parent}.`}${symbol.name}`,
      snippet: sliceLines(source, start, end),
      relatedTo: [path],
    });
  }

  return items;
};

/** Pure: narrows a PR-wide `ReviewContext` to the subset relevant for a specific batch of files. */
export const filterContextForFiles = (
  context: ReviewContext,
  batchPaths: ReadonlySet<string>,
): ReviewContext => {
  if (batchPaths.size === 0) {
    return emptyContext;
  }
  const changedSymbols = context.changedSymbols.filter((symbol) => batchPaths.has(symbol.path));
  const changedSymbolNames = new Set(changedSymbols.map((symbol) => symbol.name));
  const items = context.items.filter((item) => {
    if (batchPaths.has(item.path)) {
      return true;
    }
    if (item.relatedTo !== undefined && item.relatedTo.some((path) => batchPaths.has(path))) {
      return true;
    }
    return [...changedSymbolNames].some((name) => item.title.includes(name));
  });
  return {
    changedSymbols,
    items,
    dependents: context.dependents,
    tests: context.tests,
  };
};

/** Omit exact source lines already visible in this batch's diff or another excerpt.
 * Keep the original graph intact for other batches, routing and standalone queries. */
export const renderBatchContext = (
  context: ReviewContext,
  files: ReadonlyArray<ChangedFile>,
): string => {
  const seen = new Map<string, Map<number, string>>();
  for (const item of context.items) {
    if (!seen.has(item.path)) seen.set(item.path, new Map());
  }
  for (const file of files) {
    const lines = seen.get(file.path);
    if (!lines) continue;
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.newLine !== undefined) lines.set(line.newLine, line.content);
      }
    }
  }
  const items = context.items.flatMap((item) => {
    const lines = seen.get(item.path);
    const excerpt: Array<string> = [];
    let gap = false;
    for (const [index, row] of item.snippet.split("\n").entries()) {
      const n = item.startLine + index;
      const prefix = linePrefix(n);
      if (!row.startsWith(prefix)) {
        excerpt.push(row);
        gap = false;
        continue;
      }
      const text = row.slice(prefix.length);
      if (lines?.get(n) === text) {
        if (!gap) excerpt.push("…");
        gap = true;
        continue;
      }
      lines?.set(n, text);
      excerpt.push(gap ? `${n}| ${text}` : text);
      gap = false;
    }
    // A fully duplicated excerpt would only add a path, fences and an ellipsis.
    if (excerpt.length === 1 && gap) return [];
    return [{ ...item, snippet: excerpt.join("\n") }];
  });
  return renderContext({ ...context, items });
};

/** Pure: renders the context block injected into review prompts. */
export const renderContext = (context: ReviewContext): string => {
  const enclosing = context.items.filter((item) => item.kind === "enclosing");
  const related = context.items.filter((item) => item.kind !== "enclosing");
  const sections = [
    context.changedSymbols.length === 0
      ? ""
      : `## Changed symbols\n${context.changedSymbols
          .map(
            (symbol) =>
              `- ${symbol.kind} ${symbol.parent === null ? "" : `${symbol.parent}.`}${symbol.name} (${symbol.path}:${symbol.startLine})${symbol.exported ? " [exported]" : ""}`,
          )
          .join("\n")}`,
    enclosing.length === 0
      ? ""
      : `## Surrounding file context (imports & enclosing functions)\n${enclosing
          .map(
            (item) =>
              `### ${item.title} — ${item.path}:${item.startLine}\n\`\`\`\n${item.snippet}\n\`\`\``,
          )
          .join("\n\n")}`,
    related.length === 0
      ? ""
      : `## Related code\n${related
          .map(
            (item) =>
              `### ${item.title} — ${item.path}:${item.startLine}\n\`\`\`\n${item.snippet}\n\`\`\``,
          )
          .join("\n\n")}`,
    context.dependents.length === 0
      ? ""
      : `## Impacted files (import dependents)\n${context.dependents
          .slice(0, 40)
          .map((dependent) => `- ${dependent.path} (depth ${dependent.depth})`)
          .join("\n")}`,
    context.tests.length === 0
      ? ""
      : `## Related tests\n${context.tests.map((test) => `- ${test}`).join("\n")}`,
  ];
  return sections.filter((section) => section !== "").join("\n\n");
};

/**
 * Uses the code graph (plus on-the-fly parsing of PR head files when available) to
 * gather the code a reviewer needs beyond the diff: enclosing functions/imports,
 * definitions the change calls, call sites of changed symbols, import dependents
 * and related tests — trimmed to a token budget.
 */
export const buildReviewContext = <E>(
  input: BuildContextInput<E>,
): Effect.Effect<ReviewContext, DbError | E, CodeGraph> =>
  Effect.gen(function* () {
    const graph = yield* CodeGraph;
    const files = input.files.filter((file) => file.hunks.length > 0);
    const rangesByPath = new Map(files.map((file) => [file.path, changedLineRanges(file)]));

    const sources = new Map<string, Option.Option<string>>();
    const source = (path: string) => {
      const cached = sources.get(path);
      return cached === undefined
        ? input
            .readFile(path)
            .pipe(Effect.tap((content) => Effect.sync(() => sources.set(path, content))))
        : Effect.succeed(cached);
    };

    // Prefer parsing the PR head file directly so symbols & calls match PR line numbers,
    // falling back to the indexed default-branch code graph when unavailable.
    const MAX_HEAD_PARSE_FILES = 25;
    const headFiles = files
      .filter((file) => (rangesByPath.get(file.path) ?? []).length > 0)
      .slice(0, MAX_HEAD_PARSE_FILES);
    const parsedHead = yield* Effect.forEach(
      headFiles,
      (file) =>
        Effect.gen(function* () {
          const ranges = rangesByPath.get(file.path) ?? [];
          const content = yield* source(file.path);
          if (Option.isSome(content) && graph.parseSource !== undefined) {
            const facts = yield* graph.parseSource(file.path, content.value);
            if (Option.isSome(facts)) {
              const allSymbols: ReadonlyArray<GraphSymbol> = facts.value.symbols.map((sym) => ({
                ...sym,
                path: file.path,
              }));
              const changed = allSymbols.filter((sym) =>
                overlapsRanges(ranges, sym.startLine, sym.endLine),
              );
              const outboundNames = [
                ...new Set(
                  facts.value.calls
                    .filter((call) => inRanges(ranges, call.line))
                    .map((call) => call.name)
                    .filter((name) => !NOISY_CALL_NAMES.has(name)),
                ),
              ];
              return {
                path: file.path,
                content: content.value,
                allSymbols,
                changed,
                outboundNames,
              };
            }
          }
          const [changed, calls] = yield* Effect.all([
            graph.symbolsInRanges(input.repoId, file.path, ranges),
            graph.callsWithin(input.repoId, file.path, ranges),
          ]);
          const outboundNames = [
            ...new Set(
              calls.map((call) => call.toName).filter((name) => !NOISY_CALL_NAMES.has(name)),
            ),
          ];
          return {
            path: file.path,
            content: Option.getOrUndefined(content),
            allSymbols: changed,
            changed,
            outboundNames,
          };
        }),
      { concurrency: 4 },
    );

    const changedSymbols = parsedHead.flatMap((entry) => entry.changed);

    const enclosingItems: Array<ContextItem> = parsedHead.flatMap((entry) =>
      entry.content === undefined
        ? []
        : extractEnclosingItems(
            entry.path,
            entry.content,
            rangesByPath.get(entry.path) ?? [],
            entry.allSymbols,
          ),
    );

    const callerQuerySymbols = changedSymbols
      .filter((symbol) => !NOISY_CALL_NAMES.has(symbol.name))
      .map((symbol) => ({ path: symbol.path, name: symbol.name }));

    const callSites = yield* graph.callers(input.repoId, callerQuerySymbols, 40);
    const externalCallers = callSites.filter(
      (site: CallSite) => !inRanges(rangesByPath.get(site.path) ?? [], site.line),
    );
    const symbolOwners = new Map<string, Array<string>>();
    for (const symbol of changedSymbols) {
      const owners = symbolOwners.get(symbol.name) ?? [];
      owners.push(symbol.path);
      symbolOwners.set(symbol.name, owners);
    }

    const outbound = yield* Effect.forEach(
      parsedHead,
      (entry) =>
        graph
          .definitionsFor(input.repoId, entry.path, entry.outboundNames)
          .pipe(Effect.map((defs) => defs.map((def) => ({ def, fromPath: entry.path })))),
      { concurrency: 4 },
    );
    const defRelatedTo = new Map<string, Set<string>>();
    for (const { def, fromPath } of outbound.flat()) {
      const key = `${def.path}:${def.startLine}`;
      const set = defRelatedTo.get(key) ?? new Set<string>();
      set.add(fromPath);
      defRelatedTo.set(key, set);
    }
    const definitions = uniqueBy(
      outbound.flat().map((entry) => entry.def),
      (symbol) => `${symbol.path}:${symbol.startLine}`,
    ).filter((symbol) => !inRanges(rangesByPath.get(symbol.path) ?? [], symbol.startLine));

    const paths = files.map((file) => file.path);
    const dependents = yield* graph.dependents(input.repoId, paths, input.depth);
    const tests = yield* graph.relatedTests(input.repoId, paths);

    const definitionItems = yield* Effect.forEach(definitions.slice(0, 25), (symbol) =>
      source(symbol.path).pipe(
        Effect.map((content) =>
          Option.map(content, (text): ContextItem => {
            const end = Math.min(symbol.endLine, symbol.startLine + MAX_DEFINITION_LINES);
            const key = `${symbol.path}:${symbol.startLine}`;
            return {
              kind: "definition",
              path: symbol.path,
              startLine: symbol.startLine,
              endLine: end,
              title: `Definition of ${symbol.name}`,
              snippet: sliceLines(text, symbol.startLine, end),
              relatedTo: [...(defRelatedTo.get(key) ?? [])],
            };
          }),
        ),
      ),
    );

    const callerItems = yield* Effect.forEach(
      uniqueBy(externalCallers, (site) => `${site.path}:${site.line}`).slice(0, 25),
      (site) =>
        source(site.path).pipe(
          Effect.map((content) =>
            Option.map(content, (text): ContextItem => ({
              kind: "caller",
              path: site.path,
              startLine: Math.max(1, site.line - CALLER_RADIUS),
              endLine: site.line + CALLER_RADIUS,
              title: `Call to ${site.toName}${site.fromSymbol === null ? "" : ` from ${site.fromSymbol}`}`,
              snippet: sliceLines(
                text,
                Math.max(1, site.line - CALLER_RADIUS),
                site.line + CALLER_RADIUS,
              ),
              relatedTo: symbolOwners.get(site.toName) ?? [],
            })),
          ),
        ),
    );

    const items = takeWithinBudget(
      [
        ...enclosingItems,
        ...definitionItems.flatMap((item) => Option.toArray(item)),
        ...callerItems.flatMap((item) => Option.toArray(item)),
      ],
      input.budgetTokens,
      (item) => estimateTokens(item.snippet) + 20,
    );

    return { changedSymbols, items, dependents, tests };
  });
