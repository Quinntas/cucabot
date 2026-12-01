CREATE TABLE "installation_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"installation_id" bigint NOT NULL,
	"email" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"invited_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repo_guidelines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
	"installation_id" bigint NOT NULL,
	"repo_id" bigint,
	"title" text NOT NULL,
	"path_glob" text,
	"content" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "repository_secrets" (
	"repo_id" bigint,
	"name" text,
	"ciphertext" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_secrets_pkey" PRIMARY KEY("repo_id","name")
);
--> statement-breakpoint
ALTER TABLE "model_credentials" ADD COLUMN "repo_id" bigint;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "repositories" ADD COLUMN "settings" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE INDEX "model_credentials_scope_idx" ON "model_credentials" ("installation_id","repo_id");--> statement-breakpoint
CREATE UNIQUE INDEX "installation_invites_org_email_idx" ON "installation_invites" ("installation_id","email");--> statement-breakpoint
CREATE INDEX "repo_guidelines_scope_idx" ON "repo_guidelines" ("installation_id","repo_id");--> statement-breakpoint
ALTER TABLE "model_credentials" ADD CONSTRAINT "model_credentials_repo_id_repositories_id_fkey" FOREIGN KEY ("repo_id") REFERENCES "repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "installation_invites" ADD CONSTRAINT "installation_invites_installation_id_installations_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "installations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "installation_invites" ADD CONSTRAINT "installation_invites_invited_by_user_id_fkey" FOREIGN KEY ("invited_by") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "repo_guidelines" ADD CONSTRAINT "repo_guidelines_installation_id_installations_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "installations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "repo_guidelines" ADD CONSTRAINT "repo_guidelines_repo_id_repositories_id_fkey" FOREIGN KEY ("repo_id") REFERENCES "repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "repository_secrets" ADD CONSTRAINT "repository_secrets_repo_id_repositories_id_fkey" FOREIGN KEY ("repo_id") REFERENCES "repositories"("id") ON DELETE CASCADE;