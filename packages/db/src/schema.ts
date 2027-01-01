import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/** Copper amounts are bigint columns read as JS numbers (safe up to ~900 billion gold). */
const copper = (name: string) => bigint(name, { mode: "number" });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

// ---------------------------------------------------------------------------
// Provider-derived market data (subject to provider TTL and attribution rules)
// ---------------------------------------------------------------------------

export const markets = pgTable("markets", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  label: text("label").notNull(),
  region: text("region").notNull(),
  faction: text("faction").notNull(),
  ruleset: text("ruleset").notNull(),
  rulesetId: integer("ruleset_id").notNull(),
  houseId: integer("house_id").notNull(),
  namespace: text("namespace").notNull(),
});

export const items = pgTable(
  "items",
  {
    id: integer("id").primaryKey(), // game item id
    name: text("name").notNull(),
    /** Lower-case alternative names used by search. */
    aliases: text("aliases").array().notNull().default(sql`'{}'::text[]`),
    category: text("category").notNull().default("other"),
    /** Blizzard item class and subclass (e.g. 7 and 9 = trade goods, herb), for browsing by kind. Null until the catalog is synced. */
    itemClass: integer("item_class"),
    itemSubclass: integer("item_subclass"),
    vendorSellCopper: copper("vendor_sell_copper").notNull().default(0),
    vendorBuyCopper: copper("vendor_buy_copper"),
    /** Where vendorSellCopper came from; null = not known (or sample data). */
    vendorSellSource: text("vendor_sell_source"),
    /** Last time a vendor price source was asked about this item, found or not. */
    vendorCheckedAt: ts("vendor_checked_at"),
    isCommodity: boolean("is_commodity").notNull().default(true),
    stackSize: integer("stack_size").notNull().default(20),
  },
  (t) => [index("items_name_lower_idx").on(sql`lower(${t.name})`)],
);

export const recipes = pgTable("recipes", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  profession: text("profession").notNull(),
  skillRequired: integer("skill_required").notNull(),
  outputItemId: integer("output_item_id")
    .notNull()
    .references(() => items.id),
  outputQuantity: integer("output_quantity").notNull().default(1),
  /** Where the recipe data came from; fixture recipes are illustrative. */
  source: text("source").notNull().default("fixture"),
});

export const recipeMaterials = pgTable(
  "recipe_materials",
  {
    recipeId: integer("recipe_id")
      .notNull()
      .references(() => recipes.id, { onDelete: "cascade" }),
    itemId: integer("item_id")
      .notNull()
      .references(() => items.id),
    quantity: integer("quantity").notNull(),
  },
  (t) => [primaryKey({ columns: [t.recipeId, t.itemId] }), check("recipe_materials_qty_pos", sql`${t.quantity} > 0`)],
);

// Game data for /character and /source: replaced as a whole when it is downloaded again.

/** When each game data download last finished. */
export const dataSyncs = pgTable("data_syncs", {
  key: text("key").primaryKey(),
  syncedAt: ts("synced_at").notNull(),
});

/** One quest: giver, chain links, faction (QuestData in @fgl/market). */
export const quests = pgTable("quests", {
  id: integer("id").primaryKey(),
  name: text("name").notNull(),
  data: jsonb("data").notNull(),
});

/** Where an item comes from: quests, drops, vendors, chests (ItemSources in @fgl/market). */
export const itemSources = pgTable(
  "item_sources",
  {
    itemId: integer("item_id").primaryKey(),
    name: text("name").notNull(),
    data: jsonb("data").notNull(),
  },
  (t) => [index("item_sources_name_lower_idx").on(sql`lower(${t.name})`)],
);

/** Stats of wearable items (GearItem in @fgl/market). */
export const gearItems = pgTable("gear_items", {
  itemId: integer("item_id").primaryKey(),
  name: text("name").notNull(),
  itemClass: integer("item_class").notNull(),
  subclass: integer("subclass").notNull(),
  slot: integer("slot").notNull(),
  quality: integer("quality").notNull(),
  requiredLevel: integer("required_level").notNull(),
  data: jsonb("data").notNull(),
});

/** Random suffixes ("of the Bear") by bonus list id (GearSuffix in @fgl/market). */
export const gearSuffixes = pgTable("gear_suffixes", {
  id: integer("id").primaryKey(),
  data: jsonb("data").notNull(),
});

export const sourceSnapshots = pgTable(
  "source_snapshots",
  {
    id: serial("id").primaryKey(),
    provider: text("provider").notNull(),
    marketId: integer("market_id")
      .notNull()
      .references(() => markets.id),
    observedAt: ts("observed_at").notNull(),
    fetchedAt: ts("fetched_at").notNull(),
    schemaVersion: integer("schema_version").notNull(),
    /** "full" has listings; "aggregate" has only per-item price points (history). */
    kind: text("kind").notNull().default("full"),
    listingCount: integer("listing_count").notNull().default(0),
    /**
     * Minutes since the previous full snapshot this one was compared with to
     * estimate sales (market_sales). Null = not compared (first snapshot, a gap,
     * or a source without order books). Sales per day = sold ÷ covered minutes.
     */
    salesIntervalMinutes: integer("sales_interval_minutes"),
    /** Provider TTL: rows are purged after this time (Blizzard: 30 days). */
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [uniqueIndex("source_snapshots_unique").on(t.provider, t.marketId, t.observedAt)],
);

export const marketListings = pgTable(
  "market_listings",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => sourceSnapshots.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull(),
    variant: text("variant").notNull().default(""),
    auctionId: text("auction_id").notNull(),
    /** Null for bid-only listings, which never count toward buyout quotes. */
    unitPriceCopper: copper("unit_price_copper"),
    bidCopper: copper("bid_copper"),
    quantity: integer("quantity").notNull(),
    timeLeft: text("time_left"),
  },
  (t) => [
    uniqueIndex("market_listings_unique").on(t.snapshotId, t.auctionId),
    index("market_listings_item_idx").on(t.snapshotId, t.itemId),
  ],
);

export const marketPrices = pgTable(
  "market_prices",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => sourceSnapshots.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull(),
    minUnitPriceCopper: copper("min_unit_price_copper").notNull(),
    totalQuantity: integer("total_quantity").notNull(),
    listingCount: integer("listing_count").notNull(),
  },
  (t) => [primaryKey({ columns: [t.snapshotId, t.itemId] }), index("market_prices_item_idx").on(t.itemId)],
);

/**
 * Estimated sales per item between a snapshot and the one before it: listings
 * that vanished before they could have run out, plus partly bought stacks.
 * Derived from provider data, so it is purged with its snapshot (30 days).
 * Only items with something gone have a row; a missing row means zero.
 */
export const marketSales = pgTable(
  "market_sales",
  {
    snapshotId: integer("snapshot_id")
      .notNull()
      .references(() => sourceSnapshots.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull(),
    /** Units that look bought (could not have expired yet). Cancellations count here too. */
    soldQuantity: integer("sold_quantity").notNull().default(0),
    soldListings: integer("sold_listings").notNull().default(0),
    /** Gold value of those units at their listed price. */
    soldCopper: copper("sold_copper").notNull().default(0),
    /** Units that vanished but may have simply run out of time (not counted as sold). */
    expiredQuantity: integer("expired_quantity").notNull().default(0),
    /** Commodity units that vanished while a cheaper listing stayed up: pulled, not bought. */
    pulledQuantity: integer("pulled_quantity").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.snapshotId, t.itemId] }), index("market_sales_item_idx").on(t.itemId)],
);

// ---------------------------------------------------------------------------
// User-owned records (never purged by provider TTL)
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  discordUserId: text("discord_user_id").notNull().unique(),
  displayName: text("display_name"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const userPreferences = pgTable("user_preferences", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  marketKey: text("market_key").notNull().default("us-normal-horde"),
  region: text("region").notNull().default("us"),
  faction: text("faction").notNull().default("horde"),
  ruleset: text("ruleset").notNull().default("normal"),
  timezone: text("timezone").notNull().default("America/Chicago"),
  startingBankrollCopper: copper("starting_bankroll_copper").notNull().default(150_000),
  reserveBps: integer("reserve_bps").notNull().default(2000),
  positionCapBps: integer("position_cap_bps").notNull().default(2500),
  craftBudgetCopper: copper("craft_budget_copper"),
  targetRoiBps: integer("target_roi_bps").notNull().default(2500),
  expenseAllowanceBps: integer("expense_allowance_bps").notNull().default(200),
  ahCutBps: integer("ah_cut_bps").notNull().default(500),
  demandShareBps: integer("demand_share_bps").notNull().default(2500),
  reportChannelId: text("report_channel_id"),
  /** Quiet hours for alert DMs, local hours 0-23 in `timezone` (both null = none). */
  alertQuietStart: integer("alert_quiet_start"),
  alertQuietEnd: integer("alert_quiet_end"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const characters = pgTable("characters", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull().default("Main"),
  level: integer("level").notNull().default(42),
  className: text("class_name").notNull().default("warrior"),
  professions: jsonb("professions").$type<Record<string, number>>().notNull().default({ mining: 150, blacksmithing: 150 }),
  knownRecipeIds: jsonb("known_recipe_ids").$type<number[]>().notNull().default([]),
  /** Blizzard profile slug ("aria-stonefield") when synced from the Profile API; null = entered by hand. */
  blizzardSlug: text("blizzard_slug"),
  race: text("race"),
  faction: text("faction"),
  ruleset: text("ruleset"),
  syncedAt: ts("synced_at"),
  active: boolean("active").notNull().default(true),
});

/** Running balances per user, updated atomically with each transaction. */
export const cashAccounts = pgTable(
  "cash_accounts",
  {
    userId: integer("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Cash when the ledger was opened (the starting bankroll). */
    openingCashCopper: copper("opening_cash_copper").notNull(),
    cashCopper: copper("cash_copper").notNull(),
    depositsHeldCopper: copper("deposits_held_copper").notNull().default(0),
    realizedProceedsCopper: copper("realized_proceeds_copper").notNull().default(0),
    realizedCostCopper: copper("realized_cost_copper").notNull().default(0),
    realizedExpensesCopper: copper("realized_expenses_copper").notNull().default(0),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("cash_accounts_deposits_nonneg", sql`${t.depositsHeldCopper} >= 0`)],
);

export type TransactionKind = "buy" | "craft" | "list" | "unlist" | "sell" | "adjust" | "reversal";

/** Exact per-item effect of a transaction, stored so undo can invert it. */
export interface ItemDelta {
  itemId: number;
  quantity: number;
  cost: number;
}
export interface ListingChange {
  listingId: number;
  created?: boolean;
  before?: { quantity: number; status: string; depositCopper: number };
  after?: { quantity: number; status: string; depositCopper: number };
}
export interface TransactionEffects {
  cash: number;
  depositsHeld: number;
  realizedProceeds: number;
  realizedCost: number;
  realizedExpenses: number;
  items: ItemDelta[];
  listings: ListingChange[];
}

export const transactions = pgTable(
  "transactions",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<TransactionKind>().notNull(),
    itemId: integer("item_id"),
    recipeId: integer("recipe_id"),
    quantity: integer("quantity"),
    unitPriceCopper: copper("unit_price_copper"),
    grossCopper: copper("gross_copper"),
    feeCopper: copper("fee_copper"),
    cashDeltaCopper: copper("cash_delta_copper").notNull(),
    realizedPnlDeltaCopper: copper("realized_pnl_delta_copper").notNull().default(0),
    effects: jsonb("effects").$type<TransactionEffects>().notNull(),
    /** The validated command input, kept so exports can be replayed exactly. */
    input: jsonb("input").$type<Record<string, unknown>>().notNull().default({}),
    /** Discord interaction id (or another idempotency key). Duplicates never apply twice. */
    interactionId: text("interaction_id").notNull(),
    source: text("source").notNull().default("discord"),
    notes: text("notes"),
    reversesId: integer("reverses_id"),
    reversedById: integer("reversed_by_id"),
    occurredAt: ts("occurred_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("transactions_interaction_unique").on(t.userId, t.interactionId),
    index("transactions_user_idx").on(t.userId, t.id),
  ],
);

export const inventoryPositions = pgTable(
  "inventory_positions",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull(),
    quantity: integer("quantity").notNull(),
    /** Total cost basis in copper; weighted average = total / quantity. */
    totalCostCopper: copper("total_cost_copper").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.itemId] }),
    check("inventory_qty_nonneg", sql`${t.quantity} >= 0`),
    check("inventory_cost_nonneg", sql`${t.totalCostCopper} >= 0`),
  ],
);

export type ListingStatus = "active" | "sold" | "cancelled" | "expired" | "voided";

export const listings = pgTable(
  "listings",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull(),
    quantity: integer("quantity").notNull(),
    originalQuantity: integer("original_quantity").notNull(),
    unitPriceCopper: copper("unit_price_copper").notNull(),
    /** Deposit still held (returned on sale, lost on cancel or expiry). */
    depositCopper: copper("deposit_copper").notNull().default(0),
    status: text("status").$type<ListingStatus>().notNull().default("active"),
    createdTxId: integer("created_tx_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("listings_user_item_idx").on(t.userId, t.itemId, t.status), check("listings_qty_nonneg", sql`${t.quantity} >= 0`)],
);

export const importBatches = pgTable(
  "import_batches",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    contentHash: text("content_hash").notNull(),
    transactionCount: integer("transaction_count").notNull(),
    importedAt: ts("imported_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("import_batches_unique").on(t.userId, t.contentHash)],
);

// P1 tables, created now so the schema is stable.
export const watchlists = pgTable(
  "watchlists",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("watchlists_unique").on(t.userId, t.itemId)],
);

export const alertRules = pgTable("alert_rules", {
  id: serial("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  signal: text("signal").notNull(),
  itemId: integer("item_id"),
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  cooldownMinutes: integer("cooldown_minutes").notNull().default(180),
  /** A price alert fires once per dip: it disarms when it fires and re-arms when the price goes back above target. */
  armed: boolean("armed").notNull().default(true),
  lastFiredAt: ts("last_fired_at"),
  snoozedUntil: ts("snoozed_until"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("alert_rules_user_idx").on(t.userId, t.signal)]);

/**
 * Alerts waiting to be sent as a Discord DM (an outbox). The hourly check writes
 * rows here, from the worker or the bot; only the bot, which is logged in to
 * Discord, sends them. dedupe_key stops a repeated snapshot from alerting twice.
 */
export const alertEvents = pgTable(
  "alert_events",
  {
    id: serial("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    ruleId: integer("rule_id").references(() => alertRules.id, { onDelete: "set null" }),
    signal: text("signal").notNull(),
    itemId: integer("item_id"),
    marketKey: text("market_key"),
    snapshotId: integer("snapshot_id"),
    dedupeKey: text("dedupe_key").notNull(),
    /** The rendered DM (a commands Reply). */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status").$type<"pending" | "sent" | "failed" | "expired">().notNull().default("pending"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    sentAt: ts("sent_at"),
  },
  (t) => [uniqueIndex("alert_events_dedupe").on(t.dedupeKey), index("alert_events_status_idx").on(t.status, t.createdAt), index("alert_events_user_idx").on(t.userId, t.signal, t.itemId, t.createdAt)],
);

export const jobRuns = pgTable(
  "job_runs",
  {
    id: serial("id").primaryKey(),
    jobName: text("job_name").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    scheduledFor: ts("scheduled_for").notNull(),
    startedAt: ts("started_at").notNull().defaultNow(),
    finishedAt: ts("finished_at"),
    status: text("status").notNull().default("running"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [uniqueIndex("job_runs_dedupe").on(t.jobName, t.dedupeKey)],
);

/**
 * Pinned button panels: one bot message per channel with a picture card and
 * icon buttons. The bot redraws each one every hour (and on 🔄).
 */
export const panels = pgTable(
  "panels",
  {
    id: serial("id").primaryKey(),
    guildId: text("guild_id"),
    channelId: text("channel_id").notNull(),
    /** Null until the message has been posted. */
    messageId: text("message_id"),
    /** Whose house, budget and (if showGold) gold the card shows. */
    ownerUserId: integer("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    showGold: boolean("show_gold").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
    refreshedAt: ts("refreshed_at"),
  },
  (t) => [uniqueIndex("panels_channel").on(t.channelId)],
);
