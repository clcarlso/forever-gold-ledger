import { and, asc, desc, eq, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import type { MarketDescriptor } from "@fgl/core";
import { items, markets, marketListings, marketPrices, recipeMaterials, recipes, sourceSnapshots, type DbOrTx } from "@fgl/db";
import type { BookLevel, ItemInfo, PricePoint, RecipeInfo } from "@fgl/engine";

export type MarketRow = typeof markets.$inferSelect;
export type ItemRow = typeof items.$inferSelect;
export type SnapshotRow = typeof sourceSnapshots.$inferSelect;

export async function ensureMarket(db: DbOrTx, m: MarketDescriptor): Promise<MarketRow> {
  await db
    .insert(markets)
    .values({ key: m.key, label: m.label, region: m.region, faction: m.faction, ruleset: m.ruleset, rulesetId: m.rulesetId, houseId: m.houseId, namespace: m.namespace })
    .onConflictDoNothing({ target: markets.key });
  const [row] = await db.select().from(markets).where(eq(markets.key, m.key));
  return row!;
}

export async function getMarketByKey(db: DbOrTx, key: string): Promise<MarketRow | undefined> {
  const [row] = await db.select().from(markets).where(eq(markets.key, key));
  return row;
}

export function toItemInfo(row: ItemRow): ItemInfo {
  return {
    id: row.id,
    name: row.name,
    category: row.category as ItemInfo["category"],
    vendorSellPrice: row.vendorSellCopper,
    ...(row.vendorSellSource === "classic" ? { vendorPriceUnconfirmed: true } : {}),
    vendorBuyPrice: row.vendorBuyCopper,
  };
}

export async function getItems(db: DbOrTx, ids?: number[]): Promise<ItemRow[]> {
  if (ids && ids.length === 0) return [];
  const q = db.select().from(items);
  return ids ? q.where(inArray(items.id, ids)) : q.orderBy(asc(items.name));
}

export async function getItem(db: DbOrTx, id: number): Promise<ItemRow | undefined> {
  const [row] = await db.select().from(items).where(eq(items.id, id));
  return row;
}

export async function getRecipes(db: DbOrTx): Promise<RecipeInfo[]> {
  const rs = await db.select().from(recipes).orderBy(asc(recipes.id));
  const mats = await db.select().from(recipeMaterials);
  return rs.map((r) => ({
    id: r.id,
    name: r.name,
    profession: r.profession,
    skillRequired: r.skillRequired,
    outputItemId: r.outputItemId,
    outputQuantity: r.outputQuantity,
    materials: mats.filter((m) => m.recipeId === r.id).map((m) => ({ itemId: m.itemId, quantity: m.quantity })),
  }));
}

/** Providers whose stored rows are ignored (e.g. sample "fixture" data once real sources are in use). */
const notFrom = (exclude: string[] | undefined) => (exclude?.length ? notInArray(sourceSnapshots.provider, exclude) : undefined);

/** Latest full snapshot (with listings) for a market. */
export async function latestSnapshot(db: DbOrTx, marketId: number, exclude?: string[]): Promise<SnapshotRow | undefined> {
  const [row] = await db
    .select()
    .from(sourceSnapshots)
    .where(and(eq(sourceSnapshots.marketId, marketId), eq(sourceSnapshots.kind, "full"), notFrom(exclude)))
    .orderBy(desc(sourceSnapshots.observedAt))
    .limit(1);
  return row;
}

/** The full snapshot just before `before` (to compare listings between scans). */
export async function previousSnapshot(db: DbOrTx, marketId: number, before: Date, exclude?: string[]): Promise<SnapshotRow | undefined> {
  const [row] = await db
    .select()
    .from(sourceSnapshots)
    .where(and(eq(sourceSnapshots.marketId, marketId), eq(sourceSnapshots.kind, "full"), lt(sourceSnapshots.observedAt, before), notFrom(exclude)))
    .orderBy(desc(sourceSnapshots.observedAt))
    .limit(1);
  return row;
}

export async function getBook(db: DbOrTx, snapshotId: number, itemId: number, marketKey?: string): Promise<BookLevel[]> {
  const rows = await db
    .select()
    .from(marketListings)
    .where(and(eq(marketListings.snapshotId, snapshotId), eq(marketListings.itemId, itemId)))
    .orderBy(asc(marketListings.unitPriceCopper));
  return rows.map((r) => ({ unitPrice: r.unitPriceCopper, quantity: r.quantity, auctionId: r.auctionId, timeLeft: r.timeLeft ?? undefined, marketKey }));
}

export async function getBooks(db: DbOrTx, snapshotId: number, marketKey?: string): Promise<Map<number, BookLevel[]>> {
  const rows = await db.select().from(marketListings).where(eq(marketListings.snapshotId, snapshotId));
  const out = new Map<number, BookLevel[]>();
  for (const r of rows) {
    const list = out.get(r.itemId) ?? [];
    list.push({ unitPrice: r.unitPriceCopper, quantity: r.quantity, auctionId: r.auctionId, timeLeft: r.timeLeft ?? undefined, marketKey });
    out.set(r.itemId, list);
  }
  return out;
}

/** Price history points for an item from all snapshots observed in [since, until). */
export async function getHistory(db: DbOrTx, marketId: number, itemIds: number[], since: Date, until: Date, exclude?: string[]): Promise<Map<number, PricePoint[]>> {
  const out = new Map<number, PricePoint[]>();
  if (itemIds.length === 0) return out;
  const rows = await db
    .select({ itemId: marketPrices.itemId, observedAt: sourceSnapshots.observedAt, min: marketPrices.minUnitPriceCopper, qty: marketPrices.totalQuantity })
    .from(marketPrices)
    .innerJoin(sourceSnapshots, eq(marketPrices.snapshotId, sourceSnapshots.id))
    .where(
      and(
        eq(sourceSnapshots.marketId, marketId),
        inArray(marketPrices.itemId, itemIds),
        gte(sourceSnapshots.observedAt, since),
        lt(sourceSnapshots.observedAt, until),
        notFrom(exclude),
      ),
    )
    .orderBy(asc(sourceSnapshots.observedAt));
  for (const r of rows) {
    const list = out.get(r.itemId) ?? [];
    list.push({ observedAt: r.observedAt, minUnitPrice: r.min, totalQuantity: r.qty });
    out.set(r.itemId, list);
  }
  return out;
}

/** Hours (on the hour) in the window with no snapshot at all: flagged as missing data. */
export async function findMissingHours(db: DbOrTx, marketId: number, since: Date, until: Date, exclude?: string[]): Promise<Date[]> {
  const rows = await db
    .select({ observedAt: sourceSnapshots.observedAt })
    .from(sourceSnapshots)
    .where(and(eq(sourceSnapshots.marketId, marketId), gte(sourceSnapshots.observedAt, since), lt(sourceSnapshots.observedAt, until), notFrom(exclude)));
  const seen = new Set(rows.map((r) => Math.floor(r.observedAt.getTime() / 3600_000)));
  const missing: Date[] = [];
  for (let h = Math.ceil(since.getTime() / 3600_000); h < Math.floor(until.getTime() / 3600_000); h++) {
    if (!seen.has(h)) missing.push(new Date(h * 3600_000));
  }
  return missing;
}

/** Delete provider data past its TTL. User-owned ledger records are never touched. */
export async function purgeExpiredSnapshots(db: DbOrTx, now: Date): Promise<number> {
  const deleted = await db.delete(sourceSnapshots).where(lt(sourceSnapshots.expiresAt, now)).returning({ id: sourceSnapshots.id });
  return deleted.length;
}

export async function countSnapshots(db: DbOrTx, marketId: number, exclude?: string[]): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(sourceSnapshots).where(and(eq(sourceSnapshots.marketId, marketId), notFrom(exclude)));
  return row?.n ?? 0;
}

/** Narrow a stored market row to the identity adapters use. */
export function marketIdentity(row: MarketRow): import("./types").MarketIdentity {
  return {
    region: row.region as import("@fgl/core").Region,
    faction: row.faction as import("@fgl/core").Faction,
    ruleset: row.ruleset as import("@fgl/core").Ruleset,
    houseId: row.houseId,
    namespace: row.namespace,
    rulesetId: row.rulesetId,
  };
}

/** Full order books are kept this long; older snapshots keep only their per-item price points (history). */
export const LISTINGS_KEEP_HOURS = 24;

/**
 * Drop the individual listings of full snapshots older than `keepHours` (never a
 * market's newest one) and mark them "aggregate". Their per-item lowest price and
 * supply stay for the 30-day history, so charts keep working while the database
 * holds about a day of listings instead of 30 days (~245k rows per hour).
 * Returns the number of snapshots stripped.
 */
export async function pruneOldListings(db: DbOrTx, now: Date, keepHours = LISTINGS_KEEP_HOURS): Promise<number> {
  const cutoff = new Date(now.getTime() - keepHours * 3_600_000);
  const old = await db
    .select({ id: sourceSnapshots.id, marketId: sourceSnapshots.marketId })
    .from(sourceSnapshots)
    .where(and(eq(sourceSnapshots.kind, "full"), lt(sourceSnapshots.observedAt, cutoff)));
  if (!old.length) return 0;
  const keep = new Set<number>();
  for (const marketId of new Set(old.map((o) => o.marketId))) {
    const newest = await latestSnapshot(db, marketId);
    if (newest) keep.add(newest.id);
  }
  const ids = old.map((o) => o.id).filter((id) => !keep.has(id));
  for (const id of ids) {
    await db.delete(marketListings).where(eq(marketListings.snapshotId, id));
    await db.update(sourceSnapshots).set({ kind: "aggregate" }).where(eq(sourceSnapshots.id, id));
  }
  return ids.length;
}

/**
 * Stored hourly prices for a backtest: only items that ever dipped well under
 * their usual price in the window (or under the vendor price), since nothing
 * else can become a /deals suggestion. Keeps memory small on a full market
 * (~5k items × 720 hours). Each point carries its listing count.
 */
export async function getBacktestHistory(
  db: DbOrTx,
  marketId: number,
  since: Date,
  until: Date,
  exclude?: string[],
  opts: { minPoints?: number; dipShare?: number } = {},
): Promise<Map<number, (PricePoint & { listingCount: number })[]>> {
  const window = and(eq(sourceSnapshots.marketId, marketId), gte(sourceSnapshots.observedAt, since), lt(sourceSnapshots.observedAt, until), notFrom(exclude));
  const minPrice = sql`min(${marketPrices.minUnitPriceCopper})`;
  const candidates = await db
    .select({ itemId: marketPrices.itemId })
    .from(marketPrices)
    .innerJoin(sourceSnapshots, eq(marketPrices.snapshotId, sourceSnapshots.id))
    .leftJoin(items, eq(items.id, marketPrices.itemId))
    .where(window)
    .groupBy(marketPrices.itemId, items.vendorSellCopper, items.category)
    .having(
      and(
        sql`coalesce(${items.category}, '') <> 'quest'`,
        sql`count(*) >= ${opts.minPoints ?? 24}`,
        sql`(${minPrice} < ${opts.dipShare ?? 0.85} * percentile_cont(0.9) within group (order by ${marketPrices.minUnitPriceCopper}) or ${minPrice} < coalesce(${items.vendorSellCopper}, 0))`,
      ),
    );
  const ids = candidates.map((c) => c.itemId);
  const out = new Map<number, (PricePoint & { listingCount: number })[]>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({
        itemId: marketPrices.itemId,
        observedAt: sourceSnapshots.observedAt,
        min: marketPrices.minUnitPriceCopper,
        qty: marketPrices.totalQuantity,
        listings: marketPrices.listingCount,
      })
      .from(marketPrices)
      .innerJoin(sourceSnapshots, eq(marketPrices.snapshotId, sourceSnapshots.id))
      .where(and(window, inArray(marketPrices.itemId, ids.slice(i, i + 500))))
      .orderBy(asc(sourceSnapshots.observedAt));
    for (const r of rows) {
      const list = out.get(r.itemId) ?? [];
      list.push({ observedAt: r.observedAt, minUnitPrice: r.min, totalQuantity: r.qty, listingCount: r.listings });
      out.set(r.itemId, list);
    }
  }
  return out;
}
