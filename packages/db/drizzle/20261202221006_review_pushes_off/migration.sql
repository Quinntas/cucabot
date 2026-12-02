-- Reviewing new pushes is now off by default. Saving settings used to persist the
-- old `true` default, so drop it from stored settings to fall back to the new default.
UPDATE "installations" SET "settings" = "settings" #- '{defaults,reviews,onPush}' WHERE "settings" #> '{defaults,reviews,onPush}' = 'true'::jsonb;--> statement-breakpoint
UPDATE "repositories" SET "settings" = "settings" #- '{defaults,reviews,onPush}' WHERE "settings" #> '{defaults,reviews,onPush}' = 'true'::jsonb;
