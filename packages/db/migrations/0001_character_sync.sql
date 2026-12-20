ALTER TABLE "characters" ADD COLUMN "blizzard_slug" text;--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "race" text;--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "faction" text;--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "ruleset" text;--> statement-breakpoint
ALTER TABLE "characters" ADD COLUMN "synced_at" timestamp with time zone;