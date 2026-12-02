CREATE TABLE "billing_webhook_events" (
	"webhook_id" text PRIMARY KEY,
	"event_type" text NOT NULL,
	"installation_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "installation_billing" (
	"installation_id" bigint PRIMARY KEY,
	"plan" text DEFAULT 'free' NOT NULL,
	"billing_interval" text,
	"status" text DEFAULT 'free' NOT NULL,
	"polar_customer_id" text,
	"polar_subscription_id" text,
	"polar_product_id" text,
	"current_period_start" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"polar_metadata_features" jsonb DEFAULT '{}' NOT NULL,
	"polar_metadata_limits" jsonb DEFAULT '{}' NOT NULL,
	"plan_override" text,
	"custom_features" jsonb DEFAULT '{}' NOT NULL,
	"custom_limits" jsonb DEFAULT '{}' NOT NULL,
	"override_note" text,
	"override_expires_at" timestamp with time zone,
	"override_updated_by" text,
	"last_polar_event_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cli_tokens" ADD COLUMN "kind" text DEFAULT 'personal' NOT NULL;--> statement-breakpoint
ALTER TABLE "cli_tokens" ADD COLUMN "installation_id" bigint;--> statement-breakpoint
CREATE INDEX "installation_billing_polar_customer_idx" ON "installation_billing" ("polar_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "installation_billing_polar_subscription_idx" ON "installation_billing" ("polar_subscription_id");--> statement-breakpoint
ALTER TABLE "installation_billing" ADD CONSTRAINT "installation_billing_installation_id_installations_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "installations"("id") ON DELETE CASCADE;