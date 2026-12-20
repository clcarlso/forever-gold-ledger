CREATE TABLE "alert_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"signal" text NOT NULL,
	"item_id" integer,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"cooldown_minutes" integer DEFAULT 180 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cash_accounts" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"opening_cash_copper" bigint NOT NULL,
	"cash_copper" bigint NOT NULL,
	"deposits_held_copper" bigint DEFAULT 0 NOT NULL,
	"realized_proceeds_copper" bigint DEFAULT 0 NOT NULL,
	"realized_cost_copper" bigint DEFAULT 0 NOT NULL,
	"realized_expenses_copper" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_accounts_deposits_nonneg" CHECK ("cash_accounts"."deposits_held_copper" >= 0)
);
--> statement-breakpoint
CREATE TABLE "characters" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"name" text DEFAULT 'Main' NOT NULL,
	"level" integer DEFAULT 42 NOT NULL,
	"class_name" text DEFAULT 'warrior' NOT NULL,
	"professions" jsonb DEFAULT '{"mining":150,"blacksmithing":150}'::jsonb NOT NULL,
	"known_recipe_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_batches" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"content_hash" text NOT NULL,
	"transaction_count" integer NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_positions" (
	"user_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"quantity" integer NOT NULL,
	"total_cost_copper" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inventory_positions_user_id_item_id_pk" PRIMARY KEY("user_id","item_id"),
	CONSTRAINT "inventory_qty_nonneg" CHECK ("inventory_positions"."quantity" >= 0),
	CONSTRAINT "inventory_cost_nonneg" CHECK ("inventory_positions"."total_cost_copper" >= 0)
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"vendor_sell_copper" bigint DEFAULT 0 NOT NULL,
	"vendor_buy_copper" bigint,
	"is_commodity" boolean DEFAULT true NOT NULL,
	"stack_size" integer DEFAULT 20 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"job_name" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "listings" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"quantity" integer NOT NULL,
	"original_quantity" integer NOT NULL,
	"unit_price_copper" bigint NOT NULL,
	"deposit_copper" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_tx_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listings_qty_nonneg" CHECK ("listings"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "market_listings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"snapshot_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"variant" text DEFAULT '' NOT NULL,
	"auction_id" text NOT NULL,
	"unit_price_copper" bigint,
	"bid_copper" bigint,
	"quantity" integer NOT NULL,
	"time_left" text
);
--> statement-breakpoint
CREATE TABLE "market_prices" (
	"snapshot_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"min_unit_price_copper" bigint NOT NULL,
	"total_quantity" integer NOT NULL,
	"listing_count" integer NOT NULL,
	CONSTRAINT "market_prices_snapshot_id_item_id_pk" PRIMARY KEY("snapshot_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "markets" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"region" text NOT NULL,
	"faction" text NOT NULL,
	"ruleset" text NOT NULL,
	"ruleset_id" integer NOT NULL,
	"house_id" integer NOT NULL,
	"namespace" text NOT NULL,
	CONSTRAINT "markets_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "recipe_materials" (
	"recipe_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "recipe_materials_recipe_id_item_id_pk" PRIMARY KEY("recipe_id","item_id"),
	CONSTRAINT "recipe_materials_qty_pos" CHECK ("recipe_materials"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "recipes" (
	"id" integer PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"profession" text NOT NULL,
	"skill_required" integer NOT NULL,
	"output_item_id" integer NOT NULL,
	"output_quantity" integer DEFAULT 1 NOT NULL,
	"source" text DEFAULT 'fixture' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"market_id" integer NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"schema_version" integer NOT NULL,
	"kind" text DEFAULT 'full' NOT NULL,
	"listing_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"kind" text NOT NULL,
	"item_id" integer,
	"recipe_id" integer,
	"quantity" integer,
	"unit_price_copper" bigint,
	"gross_copper" bigint,
	"fee_copper" bigint,
	"cash_delta_copper" bigint NOT NULL,
	"realized_pnl_delta_copper" bigint DEFAULT 0 NOT NULL,
	"effects" jsonb NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"interaction_id" text NOT NULL,
	"source" text DEFAULT 'discord' NOT NULL,
	"notes" text,
	"reverses_id" integer,
	"reversed_by_id" integer,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" integer PRIMARY KEY NOT NULL,
	"market_key" text DEFAULT 'us-normal-horde' NOT NULL,
	"region" text DEFAULT 'us' NOT NULL,
	"faction" text DEFAULT 'horde' NOT NULL,
	"ruleset" text DEFAULT 'normal' NOT NULL,
	"timezone" text DEFAULT 'America/Chicago' NOT NULL,
	"starting_bankroll_copper" bigint DEFAULT 150000 NOT NULL,
	"reserve_bps" integer DEFAULT 2000 NOT NULL,
	"position_cap_bps" integer DEFAULT 2500 NOT NULL,
	"craft_budget_copper" bigint,
	"target_roi_bps" integer DEFAULT 2500 NOT NULL,
	"expense_allowance_bps" integer DEFAULT 200 NOT NULL,
	"ah_cut_bps" integer DEFAULT 500 NOT NULL,
	"demand_share_bps" integer DEFAULT 2500 NOT NULL,
	"report_channel_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"discord_user_id" text NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_discord_user_id_unique" UNIQUE("discord_user_id")
);
--> statement-breakpoint
CREATE TABLE "watchlists" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_accounts" ADD CONSTRAINT "cash_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "characters" ADD CONSTRAINT "characters_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_positions" ADD CONSTRAINT "inventory_positions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_listings" ADD CONSTRAINT "market_listings_snapshot_id_source_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."source_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_prices" ADD CONSTRAINT "market_prices_snapshot_id_source_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."source_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_materials" ADD CONSTRAINT "recipe_materials_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_materials" ADD CONSTRAINT "recipe_materials_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_output_item_id_items_id_fk" FOREIGN KEY ("output_item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_snapshots" ADD CONSTRAINT "source_snapshots_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "watchlists" ADD CONSTRAINT "watchlists_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_batches_unique" ON "import_batches" USING btree ("user_id","content_hash");--> statement-breakpoint
CREATE INDEX "items_name_lower_idx" ON "items" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "job_runs_dedupe" ON "job_runs" USING btree ("job_name","dedupe_key");--> statement-breakpoint
CREATE INDEX "listings_user_item_idx" ON "listings" USING btree ("user_id","item_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "market_listings_unique" ON "market_listings" USING btree ("snapshot_id","auction_id");--> statement-breakpoint
CREATE INDEX "market_listings_item_idx" ON "market_listings" USING btree ("snapshot_id","item_id");--> statement-breakpoint
CREATE INDEX "market_prices_item_idx" ON "market_prices" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "source_snapshots_unique" ON "source_snapshots" USING btree ("provider","market_id","observed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_interaction_unique" ON "transactions" USING btree ("user_id","interaction_id");--> statement-breakpoint
CREATE INDEX "transactions_user_idx" ON "transactions" USING btree ("user_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "watchlists_unique" ON "watchlists" USING btree ("user_id","item_id");