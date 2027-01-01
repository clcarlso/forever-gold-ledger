CREATE TABLE "data_syncs" (
	"key" text PRIMARY KEY NOT NULL,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gear_items" (
	"item_id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"item_class" integer NOT NULL,
	"subclass" integer NOT NULL,
	"slot" integer NOT NULL,
	"quality" integer NOT NULL,
	"required_level" integer NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gear_suffixes" (
	"id" integer PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "item_sources" (
	"item_id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quests" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"data" jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX "item_sources_name_lower_idx" ON "item_sources" USING btree (lower("name"));