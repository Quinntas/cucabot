import { sql } from "drizzle-orm";
import { bigint, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, timestampTz } from "./columns.ts";

export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

export const jobs = pgTable(
  "jobs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<unknown>().notNull(),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAt: timestampTz("run_at").notNull().defaultNow(),
    startedAt: timestampTz("started_at"),
    lockedAt: timestampTz("locked_at"),
    lastError: text("last_error"),
    dedupeKey: text("dedupe_key"),
    createdAt: createdAt(),
    finishedAt: timestampTz("finished_at"),
  },
  (table) => [
    index("jobs_ready_idx").on(table.status, table.runAt),
    uniqueIndex("jobs_dedupe_idx")
      .on(table.dedupeKey)
      .where(sql`${table.status} in ('queued', 'running')`),
  ],
);
