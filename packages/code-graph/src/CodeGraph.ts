import { sha256 } from "@cucabot/core";
import {
  codeEdges,
  codeFiles,
  codeSymbols,
  type Database,
  Db,
  dbError,
  type DbError,
  type EdgeKind,
  type SymbolKind,
} from "@cucabot/db";
import { Checkout, type CheckoutTarget, type GitError, type GitHubError } from "@cucabot/github";
import { and, eq, ilike, inArray, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option } from "effect";
import { edgesFor, type EdgeRecord } from "./edges.ts";
import type { ExtractedSymbol, FileFacts } from "./extract.ts";
import { languageFor, unsupportedLanguageCounts } from "./languages.ts";
import { Parser } from "./Parser.ts";
import { buildResolveContext, type ResolveContext } from "./resolve.ts";

export interface IndexInput {
  readonly target: CheckoutTarget;
  readonly repoId: number;
  readonly sha: string;
  /** When present, only these paths are re-parsed (incremental index). */
  readonly changedPaths?: ReadonlyArray<string>;
  readonly removedPaths?: ReadonlyArray<string>;
  readonly maxFileBytes: number;
}

export interface IndexStats {
  /** Source files the bundled grammars can't parse; reviewed without graph context. */
  readonly unsupportedLanguages: ReadonlyArray<{
    readonly language: string;
    readonly count: number;
  }>;
  readonly parsed: number;
  readonly skipped: number;
  readonly removed: number;
  readonly symbols: number;
  readonly edges: number;
}

export interface GraphSymbol {
  readonly path: string;
  readonly name: string;
  readonly kind: SymbolKind;
  readonly parent: string | null;
  readonly startLine: number;
  readonly endLine: number;
  readonly exported: boolean;
  readonly signature: string;
}

export interface CallSite {
  readonly path: string;
  readonly line: number;
  readonly fromSymbol: string | null;
  readonly toName: string;
}

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export interface GraphInspectNode {
  readonly path: string;
  readonly language: string;
  readonly size: number;
  readonly symbolCount: number;
  readonly inDegree: number;
  readonly outDegree: number;
  readonly matched: boolean;
  readonly symbols: ReadonlyArray<{
    readonly name: string;
    readonly kind: SymbolKind;
    readonly startLine: number;
    readonly endLine: number;
    readonly exported: boolean;
    readonly signature: string;
    readonly matched: boolean;
  }>;
}

export interface GraphInspectEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
  readonly count: number;
  readonly samples: ReadonlyArray<{
    readonly fromSymbol: string | null;
    readonly toName: string;
    readonly line: number;
  }>;
}

export interface GraphSnapshot {
  readonly indexed: boolean;
  readonly totalFiles: number;
  readonly totalSymbols: number;
  readonly totalEdges: number;
  readonly truncated: boolean;
  readonly languages: ReadonlyArray<{ readonly language: string; readonly count: number }>;
  readonly nodes: ReadonlyArray<GraphInspectNode>;
  readonly edges: ReadonlyArray<GraphInspectEdge>;
}

interface FileRecord {
  readonly path: string;
  readonly language: string;
  readonly contentHash: string;
  readonly size: number;
  readonly symbols: ReadonlyArray<ExtractedSymbol>;
  readonly edges: ReadonlyArray<EdgeRecord>;
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const CHUNK = 500;

const isResolveConfigPath = (path: string): boolean => {
  if (path.split("/").some((segment) => segment === "node_modules" || segment === "dist")) {
    return false;
  }
  const fileName = path.split("/").at(-1) ?? "";
  return fileName === "package.json" || /^tsconfig(?:\.[^/]+)?\.json$/i.test(fileName);
};

/** Pure: true when existing file import edges must be refreshed across the repository. */
export const needsFullReparse = (
  incremental: boolean,
  changedPaths?: ReadonlyArray<string>,
  removedPaths?: ReadonlyArray<string>,
): boolean =>
  !incremental ||
  (changedPaths ?? []).some(isResolveConfigPath) ||
  (removedPaths ?? []).some(isResolveConfigPath);

const chunks = <A>(items: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

const overlaps = (ranges: ReadonlyArray<LineRange>) =>
  sql.join(
    ranges.map(
      (range) =>
        sql`(${codeSymbols.startLine} <= ${range.end} and ${codeSymbols.endLine} >= ${range.start})`,
    ),
    sql` or `,
  );

const textArray = (values: ReadonlyArray<string>) =>
  sql`array[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;

const deletePaths = (tx: Transaction, repoId: number, paths: ReadonlyArray<string>) =>
  Effect.forEach(
    chunks(paths, CHUNK),
    (batch) =>
      Effect.all([
        tx
          .delete(codeSymbols)
          .where(and(eq(codeSymbols.repoId, repoId), inArray(codeSymbols.path, [...batch]))),
        tx
          .delete(codeEdges)
          .where(and(eq(codeEdges.repoId, repoId), inArray(codeEdges.fromPath, [...batch]))),
        tx
          .delete(codeFiles)
          .where(and(eq(codeFiles.repoId, repoId), inArray(codeFiles.path, [...batch]))),
      ]),
    { discard: true },
  );

const writeRecords = (tx: Transaction, repoId: number, records: ReadonlyArray<FileRecord>) =>
  Effect.gen(function* () {
    yield* deletePaths(
      tx,
      repoId,
      records.map((record) => record.path),
    );
    const files = records.map((record) => ({
      repoId,
      path: record.path,
      language: record.language,
      contentHash: record.contentHash,
      size: record.size,
    }));
    const symbols = records.flatMap((record) =>
      record.symbols.map((symbol) => ({ ...symbol, repoId, path: record.path })),
    );
    const edges = records.flatMap((record) => record.edges.map((edge) => ({ ...edge, repoId })));
    yield* Effect.forEach(
      chunks(files, CHUNK),
      (batch) => tx.insert(codeFiles).values([...batch]),
      {
        discard: true,
      },
    );
    yield* Effect.forEach(
      chunks(symbols, CHUNK),
      (batch) => tx.insert(codeSymbols).values([...batch]),
      {
        discard: true,
      },
    );
    yield* Effect.forEach(
      chunks(edges, CHUNK),
      (batch) => tx.insert(codeEdges).values([...batch]),
      {
        discard: true,
      },
    );
    return { symbols: symbols.length, edges: edges.length };
  });

export class CodeGraph extends Context.Service<
  CodeGraph,
  {
    index(input: IndexInput): Effect.Effect<IndexStats, DbError | GitError | GitHubError>;
    symbolsInRanges(
      repoId: number,
      path: string,
      ranges: ReadonlyArray<LineRange>,
    ): Effect.Effect<ReadonlyArray<GraphSymbol>, DbError>;
    /** Call sites of `name` defined in `path`, from files that import `path` (or the file itself). */
    callers(
      repoId: number,
      definitions: ReadonlyArray<{ readonly path: string; readonly name: string }>,
      limit: number,
    ): Effect.Effect<ReadonlyArray<CallSite>, DbError>;
    /** Calls made from the given line ranges of a file. */
    callsWithin(
      repoId: number,
      path: string,
      ranges: ReadonlyArray<LineRange>,
    ): Effect.Effect<ReadonlyArray<CallSite>, DbError>;
    /** Definitions with these names in `fromPath` or in files it imports. */
    definitionsFor(
      repoId: number,
      fromPath: string,
      names: ReadonlyArray<string>,
    ): Effect.Effect<ReadonlyArray<GraphSymbol>, DbError>;
    /** Files that (transitively) import the given paths, up to `depth` hops. */
    dependents(
      repoId: number,
      paths: ReadonlyArray<string>,
      depth: number,
    ): Effect.Effect<ReadonlyArray<{ readonly path: string; readonly depth: number }>, DbError>;
    relatedTests(
      repoId: number,
      paths: ReadonlyArray<string>,
    ): Effect.Effect<ReadonlyArray<string>, DbError>;
    searchSymbols(
      repoId: number,
      query: string,
      limit: number,
    ): Effect.Effect<ReadonlyArray<GraphSymbol>, DbError>;
    inspect(
      repoId: number,
      options?: { readonly query?: string; readonly limit?: number },
    ): Effect.Effect<GraphSnapshot, DbError>;
    isIndexed(repoId: number): Effect.Effect<boolean, DbError>;
    /** Parses an in-memory PR head file on-the-fly using the embedded tree-sitter parser. */
    parseSource?(path: string, source: string): Effect.Effect<Option.Option<FileFacts>>;
    /** Returns true if the source parses without syntax errors (or language is unsupported). */
    checkSyntax?(path: string, source: string): Effect.Effect<boolean>;
  }
>()("@cucabot/code-graph/CodeGraph") {
  static readonly layer = Layer.effect(
    CodeGraph,
    Effect.gen(function* () {
      const db = yield* Db;
      const checkout = yield* Checkout;
      const parser = yield* Parser;

      const symbolColumns = {
        path: codeSymbols.path,
        name: codeSymbols.name,
        kind: codeSymbols.kind,
        parent: codeSymbols.parent,
        startLine: codeSymbols.startLine,
        endLine: codeSymbols.endLine,
        exported: codeSymbols.exported,
        signature: codeSymbols.signature,
      };

      const fileHashes = (repoId: number) =>
        db
          .select({ path: codeFiles.path, hash: codeFiles.contentHash })
          .from(codeFiles)
          .where(eq(codeFiles.repoId, repoId))
          .pipe(Effect.map((rows) => new Map(rows.map((row) => [row.path, row.hash]))));

      const loadResolveContext = (
        target: CheckoutTarget,
        allFiles: ReadonlyArray<string>,
        fileSet: ReadonlySet<string>,
      ) =>
        Effect.forEach(
          allFiles.filter(isResolveConfigPath).slice(0, 200),
          (path) =>
            checkout.readFile(target, path).pipe(
              Effect.map((content) => Option.some([path, content] as const)),
              Effect.catchTag("GitError", () => Effect.succeed(Option.none())),
            ),
          { concurrency: 8 },
        ).pipe(
          Effect.map((entries) =>
            buildResolveContext(
              new Map(entries.flatMap((entry) => Option.toArray(entry))),
              fileSet,
            ),
          ),
        );

      const parseFile = (
        target: CheckoutTarget,
        path: string,
        files: ReadonlySet<string>,
        maxFileBytes: number,
        knownHash: string | undefined,
        resolveContext: ResolveContext,
      ) =>
        Effect.gen(function* () {
          const language = languageFor(path);
          if (language === undefined) {
            return Option.none<FileRecord>();
          }
          const source = yield* checkout.readFile(target, path);
          const contentHash = sha256(source);
          if (source.length > maxFileBytes || contentHash === knownHash) {
            return Option.none<FileRecord>();
          }
          const facts = yield* parser.parse(path, language.id, source);
          return Option.some<FileRecord>({
            path,
            language: language.id,
            contentHash,
            size: source.length,
            symbols: facts.symbols,
            edges: edgesFor(path, language.id, facts, files, resolveContext),
          });
        }).pipe(
          Effect.catchTags({
            ParseError: (error) =>
              Effect.logWarning(`Skipping ${path}: ${error.message}`).pipe(
                Effect.as(Option.none<FileRecord>()),
              ),
            GitError: () => Effect.succeed(Option.none<FileRecord>()),
          }),
        );

      const index = Effect.fn("CodeGraph.index")(function* (input: IndexInput) {
        return yield* checkout.withRepository(input.target, () =>
          Effect.gen(function* () {
            yield* checkout.checkoutSha(input.target, input.sha);
            const allFiles = yield* checkout.listFiles(input.target);
            const fileSet = new Set(allFiles);
            const resolveContext = yield* loadResolveContext(input.target, allFiles, fileSet);
            const hashes = yield* fileHashes(input.repoId).pipe(Effect.mapError(dbError));
            const incremental = input.changedPaths !== undefined && hashes.size > 0;
            const fullReparse = needsFullReparse(
              incremental,
              input.changedPaths,
              input.removedPaths,
            );
            const candidates = fullReparse
              ? allFiles
              : (input.changedPaths ?? []).filter((path) => fileSet.has(path));
            const removed = incremental
              ? (input.removedPaths ?? [])
              : [...hashes.keys()].filter((path) => !fileSet.has(path));

            const parsed = yield* Effect.forEach(
              candidates,
              (path) =>
                parseFile(
                  input.target,
                  path,
                  fileSet,
                  input.maxFileBytes,
                  fullReparse ? undefined : hashes.get(path),
                  resolveContext,
                ),
              { concurrency: 8 },
            );
            const records = parsed.flatMap((record) => Option.toArray(record));
            const written = yield* db
              .transaction((tx) =>
                writeRecords(tx, input.repoId, records).pipe(
                  Effect.tap(() => deletePaths(tx, input.repoId, removed)),
                ),
              )
              .pipe(Effect.mapError(dbError));
            const stats: IndexStats = {
              unsupportedLanguages: unsupportedLanguageCounts(allFiles),
              parsed: records.length,
              skipped: candidates.length - records.length,
              removed: removed.length,
              ...written,
            };
            yield* Effect.logInfo("Indexed repository", stats);
            return stats;
          }),
        );
      });

      const symbolsInRanges = (repoId: number, path: string, ranges: ReadonlyArray<LineRange>) =>
        ranges.length === 0
          ? Effect.succeed([])
          : db
              .select(symbolColumns)
              .from(codeSymbols)
              .where(
                and(eq(codeSymbols.repoId, repoId), eq(codeSymbols.path, path), overlaps(ranges)),
              )
              .pipe(Effect.mapError(dbError));

      const callers = (
        repoId: number,
        definitions: ReadonlyArray<{ readonly path: string; readonly name: string }>,
        limit: number,
      ) =>
        definitions.length === 0
          ? Effect.succeed([])
          : db
              .execute<{ path: string; line: number; from_symbol: string | null; to_name: string }>(
                sql`select distinct c.from_path as path, c.line, c.from_symbol, c.to_name
                    from ${codeEdges} c
                    join (select * from unnest(${textArray(definitions.map((definition) => definition.path))},
                                              ${textArray(definitions.map((definition) => definition.name))}) as d(path, name)) d
                      on c.to_name = d.name
                    where c.repo_id = ${repoId} and c.kind = 'call'
                      and (c.from_path = d.path or exists (
                        select 1 from ${codeEdges} i
                        where i.repo_id = ${repoId} and i.kind = 'import'
                          and i.from_path = c.from_path and i.to_path = d.path))
                    limit ${limit}`,
                "objects",
              )
              .pipe(
                Effect.map((rows) =>
                  rows.map((row) => ({
                    path: row.path,
                    line: row.line,
                    fromSymbol: row.from_symbol,
                    toName: row.to_name,
                  })),
                ),
                Effect.mapError(dbError),
              );

      const callsWithin = (repoId: number, path: string, ranges: ReadonlyArray<LineRange>) =>
        ranges.length === 0
          ? Effect.succeed([])
          : db
              .select({
                path: codeEdges.fromPath,
                line: codeEdges.line,
                fromSymbol: codeEdges.fromSymbol,
                toName: codeEdges.toName,
              })
              .from(codeEdges)
              .where(
                and(
                  eq(codeEdges.repoId, repoId),
                  eq(codeEdges.fromPath, path),
                  eq(codeEdges.kind, "call"),
                  sql.join(
                    ranges.map(
                      (range) => sql`(${codeEdges.line} between ${range.start} and ${range.end})`,
                    ),
                    sql` or `,
                  ),
                ),
              )
              .pipe(Effect.mapError(dbError));

      const definitionsFor = (repoId: number, fromPath: string, names: ReadonlyArray<string>) =>
        names.length === 0
          ? Effect.succeed([])
          : db
              .select(symbolColumns)
              .from(codeSymbols)
              .where(
                and(
                  eq(codeSymbols.repoId, repoId),
                  inArray(codeSymbols.name, [...names]),
                  sql`(${codeSymbols.path} = ${fromPath} or ${codeSymbols.path} in (
                    select to_path from ${codeEdges}
                    where repo_id = ${repoId} and kind = 'import' and from_path = ${fromPath} and to_path is not null))`,
                ),
              )
              .pipe(Effect.mapError(dbError));

      const dependents = (repoId: number, paths: ReadonlyArray<string>, depth: number) =>
        paths.length === 0
          ? Effect.succeed([])
          : db
              .execute<{ path: string; depth: number }>(
                sql`with recursive dependents(path, depth) as (
                      select p, 0 from unnest(${textArray(paths)}) as p
                      union
                      select e.from_path, d.depth + 1
                      from ${codeEdges} e join dependents d on e.to_path = d.path
                      where e.repo_id = ${repoId} and e.kind = 'import' and d.depth < ${depth}
                    )
                    select path, min(depth)::int as depth from dependents
                    where depth > 0 group by path order by depth, path limit 200`,
                "objects",
              )
              .pipe(Effect.mapError(dbError));

      const relatedTests = (repoId: number, paths: ReadonlyArray<string>) =>
        paths.length === 0
          ? Effect.succeed([])
          : db
              .selectDistinct({ path: codeEdges.fromPath })
              .from(codeEdges)
              .where(
                and(
                  eq(codeEdges.repoId, repoId),
                  eq(codeEdges.kind, "test"),
                  inArray(codeEdges.toPath, [...paths]),
                ),
              )
              .pipe(
                Effect.map((rows) => rows.map((row) => row.path)),
                Effect.mapError(dbError),
              );

      const searchSymbols = (repoId: number, query: string, limit: number) =>
        db
          .select(symbolColumns)
          .from(codeSymbols)
          .where(and(eq(codeSymbols.repoId, repoId), ilike(codeSymbols.name, `%${query}%`)))
          .limit(limit)
          .pipe(Effect.mapError(dbError));

      const inspect = Effect.fn("CodeGraph.inspect")(function* (
        repoId: number,
        options?: { readonly query?: string; readonly limit?: number },
      ) {
        const needle = (options?.query ?? "").trim().toLowerCase();
        const limit = Math.min(200, Math.max(20, options?.limit ?? 120));

        const [files, symbols, edges] = yield* Effect.all([
          db
            .select({
              path: codeFiles.path,
              language: codeFiles.language,
              size: codeFiles.size,
            })
            .from(codeFiles)
            .where(eq(codeFiles.repoId, repoId))
            .pipe(Effect.mapError(dbError)),
          db
            .select({
              path: codeSymbols.path,
              name: codeSymbols.name,
              kind: codeSymbols.kind,
              startLine: codeSymbols.startLine,
              endLine: codeSymbols.endLine,
              exported: codeSymbols.exported,
              signature: codeSymbols.signature,
            })
            .from(codeSymbols)
            .where(eq(codeSymbols.repoId, repoId))
            .pipe(Effect.mapError(dbError)),
          db
            .select({
              kind: codeEdges.kind,
              fromPath: codeEdges.fromPath,
              fromSymbol: codeEdges.fromSymbol,
              toName: codeEdges.toName,
              toPath: codeEdges.toPath,
              line: codeEdges.line,
            })
            .from(codeEdges)
            .where(eq(codeEdges.repoId, repoId))
            .pipe(Effect.mapError(dbError)),
        ]);

        if (files.length === 0) {
          return {
            indexed: false,
            totalFiles: 0,
            totalSymbols: 0,
            totalEdges: 0,
            truncated: false,
            languages: [],
            nodes: [],
            edges: [],
          } satisfies GraphSnapshot;
        }

        const fileSet = new Set(files.map((file) => file.path));
        const languageCounts = new Map<string, number>();
        for (const file of files) {
          languageCounts.set(file.language, (languageCounts.get(file.language) ?? 0) + 1);
        }
        const languages = [...languageCounts.entries()]
          .map(([language, count]) => ({ language, count }))
          .toSorted((left, right) => right.count - left.count);

        const symbolsByFile = new Map<string, Array<(typeof symbols)[number]>>();
        const filesBySymbolName = new Map<string, Set<string>>();
        for (const sym of symbols) {
          const list = symbolsByFile.get(sym.path) ?? [];
          list.push(sym);
          symbolsByFile.set(sym.path, list);
          const owners = filesBySymbolName.get(sym.name) ?? new Set<string>();
          owners.add(sym.path);
          filesBySymbolName.set(sym.name, owners);
        }

        // Index explicit file-level imports so call edges can resolve targets accurately.
        const importsByFrom = new Map<string, Set<string>>();
        for (const edge of edges) {
          if (edge.kind === "import" && edge.toPath !== null && fileSet.has(edge.toPath)) {
            const targets = importsByFrom.get(edge.fromPath) ?? new Set<string>();
            targets.add(edge.toPath);
            importsByFrom.set(edge.fromPath, targets);
          }
        }

        const resolvedEdges: Array<{
          readonly from: string;
          readonly to: string;
          readonly kind: EdgeKind;
          readonly fromSymbol: string | null;
          readonly toName: string;
          readonly line: number;
        }> = [];
        const inDegree = new Map<string, number>();
        const outDegree = new Map<string, number>();

        const addEdge = (
          from: string,
          to: string,
          kind: EdgeKind,
          fromSymbol: string | null,
          toName: string,
          line: number,
        ) => {
          if (from === to || !fileSet.has(from) || !fileSet.has(to)) {
            return;
          }
          resolvedEdges.push({ from, to, kind, fromSymbol, toName, line });
          outDegree.set(from, (outDegree.get(from) ?? 0) + 1);
          inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
        };

        for (const edge of edges) {
          if (edge.toPath !== null && fileSet.has(edge.toPath)) {
            addEdge(edge.fromPath, edge.toPath, edge.kind, edge.fromSymbol, edge.toName, edge.line);
          } else if (edge.kind === "call" || edge.kind === "extends") {
            const imported = importsByFrom.get(edge.fromPath);
            const candidates = filesBySymbolName.get(edge.toName);
            if (imported !== undefined && candidates !== undefined) {
              for (const candidate of candidates) {
                if (imported.has(candidate)) {
                  addEdge(
                    edge.fromPath,
                    candidate,
                    edge.kind,
                    edge.fromSymbol,
                    edge.toName,
                    edge.line,
                  );
                }
              }
            }
          }
        }

        const matchedFiles = new Set<string>();
        if (needle !== "") {
          for (const file of files) {
            const fileSyms = symbolsByFile.get(file.path) ?? [];
            if (
              file.path.toLowerCase().includes(needle) ||
              fileSyms.some(
                (sym) =>
                  sym.name.toLowerCase().includes(needle) ||
                  sym.signature.toLowerCase().includes(needle),
              )
            ) {
              matchedFiles.add(file.path);
            }
          }
        }

        let selectedPaths: ReadonlyArray<string>;
        if (needle !== "") {
          const withNeighbors = new Set<string>(matchedFiles);
          for (const edge of resolvedEdges) {
            if (matchedFiles.has(edge.from)) {
              withNeighbors.add(edge.to);
            } else if (matchedFiles.has(edge.to)) {
              withNeighbors.add(edge.from);
            }
          }
          selectedPaths = [...withNeighbors]
            .toSorted((left, right) => {
              const leftHit = matchedFiles.has(left) ? 1 : 0;
              const rightHit = matchedFiles.has(right) ? 1 : 0;
              if (leftHit !== rightHit) {
                return rightHit - leftHit;
              }
              const leftDeg = (inDegree.get(left) ?? 0) + (outDegree.get(left) ?? 0);
              const rightDeg = (inDegree.get(right) ?? 0) + (outDegree.get(right) ?? 0);
              return rightDeg - leftDeg || left.localeCompare(right);
            })
            .slice(0, limit);
        } else {
          selectedPaths = files
            .toSorted((left, right) => {
              const leftDeg = (inDegree.get(left.path) ?? 0) + (outDegree.get(left.path) ?? 0);
              const rightDeg = (inDegree.get(right.path) ?? 0) + (outDegree.get(right.path) ?? 0);
              if (leftDeg !== rightDeg) {
                return rightDeg - leftDeg;
              }
              const leftSyms = symbolsByFile.get(left.path)?.length ?? 0;
              const rightSyms = symbolsByFile.get(right.path)?.length ?? 0;
              return rightSyms - leftSyms || left.path.localeCompare(right.path);
            })
            .slice(0, limit)
            .map((file) => file.path);
        }

        const selectedSet = new Set(selectedPaths);
        const fileByPath = new Map(files.map((file) => [file.path, file] as const));

        const groupedEdges = new Map<
          string,
          {
            readonly from: string;
            readonly to: string;
            readonly kind: EdgeKind;
            count: number;
            samples: Array<{
              readonly fromSymbol: string | null;
              readonly toName: string;
              readonly line: number;
            }>;
          }
        >();

        for (const edge of resolvedEdges) {
          if (!selectedSet.has(edge.from) || !selectedSet.has(edge.to)) {
            continue;
          }
          const key = `${edge.from}\0${edge.to}\0${edge.kind}`;
          const existing = groupedEdges.get(key);
          if (existing === undefined) {
            groupedEdges.set(key, {
              from: edge.from,
              to: edge.to,
              kind: edge.kind,
              count: 1,
              samples: [{ fromSymbol: edge.fromSymbol, toName: edge.toName, line: edge.line }],
            });
          } else {
            existing.count += 1;
            if (existing.samples.length < 8) {
              existing.samples.push({
                fromSymbol: edge.fromSymbol,
                toName: edge.toName,
                line: edge.line,
              });
            }
          }
        }

        const nodes: Array<GraphInspectNode> = selectedPaths.flatMap((path) => {
          const file = fileByPath.get(path);
          if (file === undefined) {
            return [];
          }
          const fileSyms = (symbolsByFile.get(path) ?? [])
            .toSorted((left, right) => left.startLine - right.startLine)
            .map((sym) => ({
              name: sym.name,
              kind: sym.kind,
              startLine: sym.startLine,
              endLine: sym.endLine,
              exported: sym.exported,
              signature: sym.signature,
              matched:
                needle !== "" &&
                (sym.name.toLowerCase().includes(needle) ||
                  sym.signature.toLowerCase().includes(needle)),
            }));
          return [
            {
              path: file.path,
              language: file.language,
              size: file.size,
              symbolCount: fileSyms.length,
              inDegree: inDegree.get(path) ?? 0,
              outDegree: outDegree.get(path) ?? 0,
              matched: matchedFiles.has(path),
              symbols: fileSyms.slice(0, 60),
            },
          ];
        });

        return {
          indexed: true,
          totalFiles: files.length,
          totalSymbols: symbols.length,
          totalEdges: resolvedEdges.length,
          truncated: files.length > selectedPaths.length,
          languages,
          nodes,
          edges: [...groupedEdges.values()],
        } satisfies GraphSnapshot;
      });

      const isIndexed = (repoId: number) =>
        db
          .select({ path: codeFiles.path })
          .from(codeFiles)
          .where(eq(codeFiles.repoId, repoId))
          .limit(1)
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.mapError(dbError),
          );

      const parseSource = (path: string, source: string) => {
        const language = languageFor(path);
        if (language === undefined) {
          return Effect.succeed(Option.none<FileFacts>());
        }
        return parser.parse(path, language.id, source).pipe(
          Effect.map(Option.some),
          Effect.catchTag("ParseError", () => Effect.succeed(Option.none<FileFacts>())),
        );
      };

      const checkSyntax = (path: string, source: string) => {
        const language = languageFor(path);
        if (language === undefined || parser.isSyntaxValid === undefined) {
          return Effect.succeed(true);
        }
        return parser
          .isSyntaxValid(path, language.id, source)
          .pipe(Effect.catchTag("ParseError", () => Effect.succeed(true)));
      };

      return CodeGraph.of({
        index,
        symbolsInRanges,
        callers,
        callsWithin,
        definitionsFor,
        dependents,
        relatedTests,
        searchSymbols,
        inspect,
        isIndexed,
        parseSource,
        checkSyntax,
      });
    }),
  );
}
