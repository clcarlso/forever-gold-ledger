CREATE TABLE "market_sales" (
	"snapshot_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"sold_quantity" integer DEFAULT 0 NOT NULL,
	"sold_listings" integer DEFAULT 0 NOT NULL,
	"sold_copper" bigint DEFAULT 0 NOT NULL,
	"expired_quantity" integer DEFAULT 0 NOT NULL,
	"pulled_quantity" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "market_sales_snapshot_id_item_id_pk" PRIMARY KEY("snapshot_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "source_snapshots" ADD COLUMN "sales_interval_minutes" integer;--> statement-breakpoint
ALTER TABLE "market_sales" ADD CONSTRAINT "market_sales_snapshot_id_source_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."source_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_sales_item_idx" ON "market_sales" USING btree ("item_id");