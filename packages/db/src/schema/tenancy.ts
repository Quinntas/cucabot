import {
  bigint,
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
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
    /** Opt-in: cucabot only reviews, indexes, and runs automations on enabled repositories. */
    enabled: boolean("enabled").notNull().default(false),
    /** Per-repository overrides (same shape as installation settings). */
    settings: jsonb("settings").$type<Readonly<Record<string, unknown>>>().notNull().default({}),
    indexedSha: text("indexed_sha"),
    indexedAt: timestampTz("indexed_at"),
    /** Source files in languages the code graph can't parse yet, counted at the last index. */
    unsupportedLanguages: jsonb("unsupported_languages")
      .$type<ReadonlyArray<{ readonly language: string; readonly count: number }>>()
      .notNull()
      .default([]),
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

export const installationInvites = pgTable(
  "installation_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").$type<MemberRole>().notNull().default("member"),
    invitedBy: text("invited_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("installation_invites_org_email_idx").on(table.installationId, table.email),
  ],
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

export const repositorySecrets = pgTable(
  "repository_secrets",
  {
    repoId: bigint("repo_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ciphertext: text("ciphertext").notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.repoId, table.name] })],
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

/** Dashboard-managed custom guidelines scoped to All repositories (`repoId = null`) or one repo. */
export const repoGuidelines = pgTable(
  "repo_guidelines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    repoId: bigint("repo_id", { mode: "number" }).references(() => repositories.id, {
      onDelete: "cascade",
    }),
    title: text("title").notNull(),
    pathGlob: text("path_glob"),
    content: text("content").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("repo_guidelines_scope_idx").on(table.installationId, table.repoId)],
);

/** Who changed what: settings, secrets, repositories, model credentials, and members. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    repoId: bigint("repo_id", { mode: "number" }),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    /** Display name at the time of the change, kept if the user is later deleted. */
    actorName: text("actor_name").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    details: jsonb("details").$type<Readonly<Record<string, unknown>>>().notNull().default({}),
    /** Millisecond precision so a JS Date round-trips exactly in the page cursor. */
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date", precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("audit_log_installation_idx").on(table.installationId, table.createdAt, table.id),
  ],
);
