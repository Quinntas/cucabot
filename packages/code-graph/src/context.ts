import { estimateTokens, takeWithinBudget } from "@cucabot/core";
import type { DbError } from "@cucabot/db";
import { type ChangedFile, changedLineRanges } from "@cucabot/github";
import { Effect, Option } from "effect";
import { type CallSite, CodeGraph, type GraphSymbol, type LineRange } from "./CodeGraph.ts";

export type ContextKind = "definition" | "caller";

export interface ContextItem {
  readonly kind: ContextKind;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly title: string;
  readonly snippet: string;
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
const CALLER_RADIUS = 6;

/** Pure: numbered slice of a source file (1-based, inclusive). */
export const sliceLines = (source: string, start: number, end: number): string =>
  source
    .split("\n")
    .slice(Math.max(0, start - 1), Math.max(start, end))
    .map((line, index) => `${String(start + index).padStart(4)} | ${line}`)
    .join("\n");

const inRanges = (ranges: ReadonlyArray<LineRange>, line: number) =>
  ranges.some((range) => line >= range.start && line <= range.end);

const uniqueBy = <A>(items: ReadonlyArray<A>, key: (item: A) => string): ReadonlyArray<A> => [
  ...new Map(items.map((item) => [key(item), item])).values(),
];

/** Pure: renders the context block injected into review prompts. */
export const renderContext = (context: ReviewContext): string => {
  const sections = [
    context.changedSymbols.length === 0
      ? ""
      : `## Changed symbols\n${context.changedSymbols
          .map(
            (symbol) =>
              `- ${symbol.kind} ${symbol.parent === null ? "" : `${symbol.parent}.`}${symbol.name} (${symbol.path}:${symbol.startLine})${symbol.exported ? " [exported]" : ""}`,
          )
          .join("\n")}`,
    context.items.length === 0
      ? ""
      : `## Related code\n${context.items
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
 * Uses the code graph to gather the code a reviewer needs beyond the diff:
 * definitions the change calls, call sites of changed symbols, import
 * dependents and related tests — trimmed to a token budget.
 */
export const buildReviewContext = <E>(
  input: BuildContextInput<E>,
): Effect.Effect<ReviewContext, DbError | E, CodeGraph> =>
  Effect.gen(function* () {
    const graph = yield* CodeGraph;
    const files = input.files.filter((file) => file.hunks.length > 0);
    const rangesByPath = new Map(files.map((file) => [file.path, changedLineRanges(file)]));

    const changedSymbols = (yield* Effect.forEach(
      files,
      (file) => graph.symbolsInRanges(input.repoId, file.path, rangesByPath.get(file.path) ?? []),
      { concurrency: 4 },
    )).flat();

    const callSites = yield* graph.callers(
      input.repoId,
      changedSymbols.map((symbol) => ({ path: symbol.path, name: symbol.name })),
      40,
    );
    const externalCallers = callSites.filter(
      (site: CallSite) => !inRanges(rangesByPath.get(site.path) ?? [], site.line),
    );

    const outbound = yield* Effect.forEach(
      files,
      (file) =>
        graph
          .callsWithin(input.repoId, file.path, rangesByPath.get(file.path) ?? [])
          .pipe(
            Effect.flatMap((calls) =>
              graph.definitionsFor(input.repoId, file.path, [
                ...new Set(calls.map((call) => call.toName)),
              ]),
            ),
          ),
      { concurrency: 4 },
    );
    const definitions = uniqueBy(
      outbound.flat(),
      (symbol) => `${symbol.path}:${symbol.startLine}`,
    ).filter((symbol) => !inRanges(rangesByPath.get(symbol.path) ?? [], symbol.startLine));

    const paths = files.map((file) => file.path);
    const dependents = yield* graph.dependents(input.repoId, paths, input.depth);
    const tests = yield* graph.relatedTests(input.repoId, paths);

    const sources = new Map<string, Option.Option<string>>();
    const source = (path: string) => {
      const cached = sources.get(path);
      return cached === undefined
        ? input
            .readFile(path)
            .pipe(Effect.tap((content) => Effect.sync(() => sources.set(path, content))))
        : Effect.succeed(cached);
    };

    const definitionItems = yield* Effect.forEach(definitions.slice(0, 25), (symbol) =>
      source(symbol.path).pipe(
        Effect.map((content) =>
          Option.map(content, (text): ContextItem => {
            const end = Math.min(symbol.endLine, symbol.startLine + MAX_DEFINITION_LINES);
            return {
              kind: "definition",
              path: symbol.path,
              startLine: symbol.startLine,
              endLine: end,
              title: `Definition of ${symbol.name}`,
              snippet: sliceLines(text, symbol.startLine, end),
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
            })),
          ),
        ),
    );

    const items = takeWithinBudget(
      [...definitionItems, ...callerItems].flatMap((item) => Option.toArray(item)),
      input.budgetTokens,
      (item) => estimateTokens(item.snippet) + 20,
    );

    return { changedSymbols, items, dependents, tests };
  });
