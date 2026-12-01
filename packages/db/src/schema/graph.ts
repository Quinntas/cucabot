import { bigint, boolean, index, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { repositories } from "./tenancy.ts";

const repoId = () =>
  bigint("repo_id", { mode: "number" })
    .notNull()
    .references(() => repositories.id, { onDelete: "cascade" });

export const codeFiles = pgTable(
  "code_files",
  {
    repoId: repoId(),
    path: text("path").notNull(),
    language: text("language").notNull(),
    contentHash: text("content_hash").notNull(),
    size: integer("size").notNull(),
  },
  (table) => [primaryKey({ columns: [table.repoId, table.path] })],
);

export type SymbolKind = "function" | "class" | "method" | "interface" | "type" | "variable";

export const codeSymbols = pgTable(
  "code_symbols",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repoId: repoId(),
    path: text("path").notNull(),
    name: text("name").notNull(),
    kind: text("kind").$type<SymbolKind>().notNull(),
    parent: text("parent"),
    startLine: integer("start_line").notNull(),
    endLine: integer("end_line").notNull(),
    exported: boolean("exported").notNull().default(false),
    signature: text("signature").notNull(),
  },
  (table) => [
    index("code_symbols_name_idx").on(table.repoId, table.name),
    index("code_symbols_path_idx").on(table.repoId, table.path),
  ],
);

export type EdgeKind = "import" | "call" | "extends" | "test";

export const codeEdges = pgTable(
  "code_edges",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    repoId: repoId(),
    kind: text("kind").$type<EdgeKind>().notNull(),
    fromPath: text("from_path").notNull(),
    fromSymbol: text("from_symbol"),
    toName: text("to_name").notNull(),
    toPath: text("to_path"),
    line: integer("line").notNull(),
  },
  (table) => [
    index("code_edges_from_idx").on(table.repoId, table.fromPath),
    index("code_edges_to_path_idx").on(table.repoId, table.toPath),
    index("code_edges_to_name_idx").on(table.repoId, table.toName),
  ],
);
