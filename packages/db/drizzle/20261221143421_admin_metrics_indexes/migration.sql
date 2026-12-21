CREATE INDEX "session_updated_at_idx" ON "session" ("updated_at");--> statement-breakpoint
CREATE INDEX "agent_runs_created_idx" ON "agent_runs" ("created_at");--> statement-breakpoint
CREATE INDEX "findings_created_idx" ON "findings" ("created_at");--> statement-breakpoint
CREATE INDEX "pull_requests_first_review_idx" ON "pull_requests" ("first_review_at");