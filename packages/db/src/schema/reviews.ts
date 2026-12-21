import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, timestampTz, updatedAt } from "./columns.ts";
import { installations, repositories } from "./tenancy.ts";

export type PullRequestState = "open" | "closed" | "merged";

export const pullRequests = pgTable(
  "pull_requests",
  {
    repoId: bigint("repo_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    title: text("title").notNull(),
    author: text("author").notNull(),
    state: text("state").$type<PullRequestState>().notNull().default("open"),
    draft: boolean("draft").notNull().default(false),
    headSha: text("head_sha").notNull(),
    headRef: text("head_ref").notNull(),
    baseRef: text("base_ref").notNull(),
    additions: integer("additions").notNull().default(0),
    deletions: integer("deletions").notNull().default(0),
    jiraKey: text("jira_key"),
    openedAt: timestampTz("opened_at").notNull(),
    firstReviewAt: timestampTz("first_review_at"),
    mergedAt: timestampTz("merged_at"),
    closedAt: timestampTz("closed_at"),
    lastReviewedSha: text("last_reviewed_sha"),
    summaryCommentId: bigint("summary_comment_id", { mode: "number" }),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.repoId, table.number] }),
    index("pull_requests_installation_idx").on(table.installationId, table.openedAt),
    index("pull_requests_first_review_idx").on(table.firstReviewAt),
  ],
);

/** `unaddressed`: still open when the pull request merged. */
export type FindingStatus = "open" | "fixed" | "dismissed" | "resolved" | "unaddressed";

export const findings = pgTable(
  "findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repoId: bigint("repo_id", { mode: "number" })
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    prNumber: integer("pr_number").notNull(),
    fingerprint: text("fingerprint").notNull(),
    path: text("path").notNull(),
    line: integer("line"),
    severity: text("severity").notNull(),
    category: text("category").notNull(),
    blocker: boolean("blocker").notNull().default(false),
    confidence: real("confidence").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    status: text("status").$type<FindingStatus>().notNull().default("open"),
    commentId: bigint("comment_id", { mode: "number" }),
    reviewSha: text("review_sha").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("findings_pr_idx").on(table.repoId, table.prNumber),
    index("findings_fingerprint_idx").on(table.repoId, table.fingerprint),
    index("findings_comment_idx").on(table.commentId),
    index("findings_created_idx").on(table.createdAt),
  ],
);

/** `pending`: learned while approval is required; not used until an admin approves it. */
export type MemoryState =
  | "active"
  | "aging"
  | "low_confidence"
  | "archived"
  | "protected"
  | "pending";

export const memories = pgTable(
  "memories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    installationId: bigint("installation_id", { mode: "number" })
      .notNull()
      .references(() => installations.id, { onDelete: "cascade" }),
    repoId: bigint("repo_id", { mode: "number" }).references(() => repositories.id, {
      onDelete: "cascade",
    }),
    category: text("category").notNull(),
    pattern: text("pattern").notNull(),
    rationale: text("rationale").notNull(),
    pathGlob: text("path_glob"),
    confidence: real("confidence").notNull(),
    observations: integer("observations").notNull().default(1),
    state: text("state").$type<MemoryState>().notNull().default("active"),
    pinned: boolean("pinned").notNull().default(false),
    edited: boolean("edited").notNull().default(false),
    disabled: boolean("disabled").notNull().default(false),
    source: text("source"),
    /** Reviews that included this memory in the prompt. */
    appliedCount: integer("applied_count").notNull().default(0),
    /** Fixes and lessons that backed the rule up. */
    reinforcedCount: integer("reinforced_count").notNull().default(0),
    /** Dismissed findings that went against the rule. */
    weakenedCount: integer("weakened_count").notNull().default(0),
    lastSeenAt: timestampTz("last_seen_at").notNull().defaultNow(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("memories_scope_idx").on(table.installationId, table.repoId)],
);

export type AgentRunKind =
  | "review"
  | "summary"
  | "ci_fix"
  | "review_fix"
  | "dependency_bundle"
  | "release_notes"
  | "compliance"
  | "answer"
  | "index"
  | "memory"
  | "digest";

export type AgentRunStatus = "succeeded" | "failed" | "skipped";

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    repoId: bigint("repo_id", { mode: "number" }),
    prNumber: integer("pr_number"),
    kind: text("kind").$type<AgentRunKind>().notNull(),
    status: text("status").$type<AgentRunStatus>().notNull(),
    model: text("model"),
    summary: text("summary"),
    details: jsonb("details").$type<Readonly<Record<string, unknown>>>().notNull().default({}),
    durationMillis: integer("duration_ms").notNull().default(0),
    createdAt: createdAt(),
  },
  (table) => [
    index("agent_runs_installation_idx").on(table.installationId, table.createdAt),
    // Company-wide windows across every installation (admin metrics, operator metrics).
    index("agent_runs_created_idx").on(table.createdAt),
  ],
);
