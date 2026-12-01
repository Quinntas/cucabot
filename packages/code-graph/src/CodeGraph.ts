import { sha256 } from "@cucabot/core";
import {
  codeEdges,
  codeFiles,
  codeSymbols,
  type Database,
  Db,
  dbError,
  type DbError,
  type SymbolKind,
} from "@cucabot/db";
import { Checkout, type CheckoutTarget, type GitError, type GitHubError } from "@cucabot/github";
import { and, eq, ilike, inArray, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option } from "effect";
import { edgesFor, type EdgeRecord } from "./edges.ts";
import type { ExtractedSymbol } from "./extract.ts";
import { languageFor } from "./languages.ts";
import { Parser } from "./Parser.ts";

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
    isIndexed(repoId: number): Effect.Effect<boolean, DbError>;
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

      const parseFile = (
        target: CheckoutTarget,
        path: string,
        files: ReadonlySet<string>,
        maxFileBytes: number,
        knownHash: string | undefined,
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
            edges: edgesFor(path, language.id, facts, files),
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
            const hashes = yield* fileHashes(input.repoId).pipe(Effect.mapError(dbError));
            const incremental = input.changedPaths !== undefined && hashes.size > 0;
            const candidates = incremental
              ? (input.changedPaths ?? []).filter((path) => fileSet.has(path))
              : allFiles;
            const removed = incremental
              ? (input.removedPaths ?? [])
              : [...hashes.keys()].filter((path) => !fileSet.has(path));

            const parsed = yield* Effect.forEach(
              candidates,
              (path) =>
                parseFile(input.target, path, fileSet, input.maxFileBytes, hashes.get(path)),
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

      return CodeGraph.of({
        index,
        symbolsInRanges,
        callers,
        callsWithin,
        definitionsFor,
        dependents,
        relatedTests,
        searchSymbols,
        isIndexed,
      });
    }),
  );
}
