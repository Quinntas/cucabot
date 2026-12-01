import {
  bigint,
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { createdAt, timestampTz, updatedAt } from "./columns.ts";

export const installations = pgTable("installations", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  accountId: bigint("account_id", { mode: "number" }).notNull(),
  accountLogin: text("account_login").notNull(),
  accountType: text("account_type").$type<"User" | "Organization">().notNull(),
  settings: jsonb("settings").$type<Readonly<Record<string, unknown>>>().notNull().default({}),
  suspended: boolean("suspended").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const repositories = pgTable(
  "repositories",
  {
    id: bigint("id", { mode: "number" }).primaryKey(),
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    defaultBranch: text("default_branch").notNull().default("main"),
    private: boolean("private").notNull().default(true),
    indexedSha: text("indexed_sha"),
    indexedAt: timestampTz("indexed_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("repositories_installation_idx").on(table.installationId),
    uniqueIndex("repositories_full_name_idx").on(table.owner, table.name),
  ],
);

export type MemberRole = "admin" | "member";

export const installationMembers = pgTable(
  "installation_members",
  {
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").$type<MemberRole>().notNull().default("member"),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.installationId, table.userId] })],
);

export const installationSecrets = pgTable(
  "installation_secrets",
  {
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ciphertext: text("ciphertext").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.installationId, table.name] })],
);

export type SharedRuleMode = "pick" | "owner" | "excluded";

export const sharedRules = pgTable(
  "shared_rules",
  {
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    mode: text("mode").$type<SharedRuleMode>().notNull().default("pick"),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.installationId, table.path] })],
);
