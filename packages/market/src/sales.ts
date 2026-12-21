import { and, asc, desc, eq, gte, inArray, isNotNull, lt, lte, notInArray } from "drizzle-orm";
import { items, marketListings, marketSales, sourceSnapshots, type Db, type DbOrTx } from "@fgl/db";
import { estimateSales, type SalesListing, type SalesPoint } from "@fgl/engine";

export interface SalesEstimateResult {
  /** Items with estimated sales in this comparison (0 when skipped). */
  items: number;
  /** Total units estimated sold, across all items. */
  sold: number;
  /** Why no comparison was made, if none was. */
  skipped?: string;
}

/**
 * Compare a freshly stored snapshot with the same source's previous one for this
 * house and store the estimated sales per item (market_sales). Runs after the
 * snapshot is committed, so a failure here never loses price data.
 */
export async function recordSalesEstimate(db: Db, snapshotId: number, curr: readonly SalesListing[]): Promise<SalesEstimateResult> {
  const [snap] = await db.select().from(sourceSnapshots).where(eq(sourceSnapshots.id, snapshotId));
  if (!snap) return { items: 0, sold: 0, skipped: "snapshot not found" };
  const [prev] = await db
    .select()
    .from(sourceSnapshots)
    .where(and(eq(sourceSnapshots.marketId, snap.marketId), eq(sourceSnapshots.provider, snap.provider), eq(sourceSnapshots.kind, "full"), lt(sourceSnapshots.observedAt, snap.observedAt)))
    .orderBy(desc(sourceSnapshots.observedAt))
    .limit(1);
  if (!prev) return { items: 0, sold: 0, skipped: "first snapshot" };
  const gap = (snap.observedAt.getTime() - prev.observedAt.getTime()) / 60_000;
  const before = await db
    .select({ auctionId: marketListings.auctionId, itemId: marketListings.itemId, unitPrice: marketListings.unitPriceCopper, quantity: marketListings.quantity, timeLeft: marketListings.timeLeft })
    .from(marketListings)
    .where(eq(marketListings.snapshotId, prev.id));
  const ids = [...new Set(before.map((l) => l.itemId))];
  const commodities = new Set<number>();
  for (let i = 0; i < ids.length; i += 5000) {
    const rows = await db
      .select({ id: items.id })
      .from(items)
      .where(and(inArray(items.id, ids.slice(i, i + 5000)), eq(items.isCommodity, true)));
    for (const r of rows) commodities.add(r.id);
  }
  const cmp = estimateSales(before, curr, gap, (id) => commodities.has(id));
  if (!cmp.ok) return { items: 0, sold: 0, skipped: cmp.reason };
  const rows = [...cmp.items.values()].map((s) => ({ snapshotId, ...s }));
  await db.transaction(async (tx) => {
    for (let i = 0; i < rows.length; i += 500) await tx.insert(marketSales).values(rows.slice(i, i + 500)).onConflictDoNothing();
    await tx.update(sourceSnapshots).set({ salesIntervalMinutes: Math.round(gap) }).where(eq(sourceSnapshots.id, snapshotId));
  });
  return { items: rows.filter((r) => r.soldQuantity > 0).length, sold: rows.reduce((n, r) => n + r.soldQuantity, 0) };
}

/** Every compared snapshot in [since, until] with this item's estimated sales (zero when it had none). */
export async function getSalesPoints(db: DbOrTx, marketId: number, itemId: number, since: Date, until: Date, exclude?: string[]): Promise<SalesPoint[]> {
  const snaps = await db
    .select({ id: sourceSnapshots.id, observedAt: sourceSnapshots.observedAt, minutes: sourceSnapshots.salesIntervalMinutes })
    .from(sourceSnapshots)
    .where(
      and(
        eq(sourceSnapshots.marketId, marketId),
        isNotNull(sourceSnapshots.salesIntervalMinutes),
        gte(sourceSnapshots.observedAt, since),
        lte(sourceSnapshots.observedAt, until),
        exclude?.length ? notInArray(sourceSnapshots.provider, exclude) : undefined,
      ),
    )
    .orderBy(asc(sourceSnapshots.observedAt));
  if (!snaps.length) return [];
  const sales = await db
    .select({ snapshotId: marketSales.snapshotId, sold: marketSales.soldQuantity, copper: marketSales.soldCopper })
    .from(marketSales)
    .innerJoin(sourceSnapshots, eq(marketSales.snapshotId, sourceSnapshots.id))
    .where(and(eq(marketSales.itemId, itemId), eq(sourceSnapshots.marketId, marketId), gte(sourceSnapshots.observedAt, since), lte(sourceSnapshots.observedAt, until)));
  const bySnap = new Map(sales.map((s) => [s.snapshotId, s]));
  return snaps.map((s) => ({ observedAt: s.observedAt, intervalMinutes: s.minutes!, soldQuantity: bySnap.get(s.id)?.sold ?? 0, soldCopper: bySnap.get(s.id)?.copper ?? 0 }));
}

/**
 * getSalesPoints for many items at once (the economy index): every compared
 * snapshot in [since, until] for every item, zero when it sold nothing.
 */
export async function getSalesPointsForItems(db: DbOrTx, marketId: number, itemIds: number[], since: Date, until: Date, exclude?: string[]): Promise<Map<number, SalesPoint[]>> {
  const out = new Map<number, SalesPoint[]>();
  if (!itemIds.length) return out;
  const snaps = await db
    .select({ id: sourceSnapshots.id, observedAt: sourceSnapshots.observedAt, minutes: sourceSnapshots.salesIntervalMinutes })
    .from(sourceSnapshots)
    .where(
      and(
        eq(sourceSnapshots.marketId, marketId),
        isNotNull(sourceSnapshots.salesIntervalMinutes),
        gte(sourceSnapshots.observedAt, since),
        lte(sourceSnapshots.observedAt, until),
        exclude?.length ? notInArray(sourceSnapshots.provider, exclude) : undefined,
      ),
    )
    .orderBy(asc(sourceSnapshots.observedAt));
  if (!snaps.length) return out;
  const sales = await db
    .select({ snapshotId: marketSales.snapshotId, itemId: marketSales.itemId, sold: marketSales.soldQuantity, copper: marketSales.soldCopper })
    .from(marketSales)
    .innerJoin(sourceSnapshots, eq(marketSales.snapshotId, sourceSnapshots.id))
    .where(and(inArray(marketSales.itemId, itemIds), eq(sourceSnapshots.marketId, marketId), gte(sourceSnapshots.observedAt, since), lte(sourceSnapshots.observedAt, until)));
  const byKey = new Map(sales.map((s) => [`${s.snapshotId}:${s.itemId}`, s]));
  for (const id of itemIds) {
    out.set(
      id,
      snaps.map((s) => {
        const r = byKey.get(`${s.id}:${id}`);
        return { observedAt: s.observedAt, intervalMinutes: s.minutes!, soldQuantity: r?.sold ?? 0, soldCopper: r?.copper ?? 0 };
      }),
    );
  }
  return out;
}
