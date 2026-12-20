import { sameMarket } from "@fgl/core";
import { items, marketListings, marketPrices, recipeMaterials, recipes, sourceSnapshots, type DbOrTx, type Db } from "@fgl/db";
import type { MarketRow } from "./repository";
import type { AggregatePoint, NormalizedSnapshot } from "./types";
import { MarketValidationError } from "./types";
import { PROVIDER_POLICIES, storeLimitSeconds, type ProviderId } from "./providers/policy";
import type { FixtureData } from "./fixture";
import { recordSalesEstimate, type SalesEstimateResult } from "./sales";

export interface IngestResult {
  status: "ingested" | "duplicate";
  snapshotId: number | null;
  listings: number;
  items: number;
  skipped: number;
  /** Estimated sales since the previous snapshot (see sales.ts). */
  sales?: SalesEstimateResult;
}

/** Reject a snapshot that is not for exactly this market (never mix rulesets, factions or houses). */
export function validateSnapshotMarket(snapshot: NormalizedSnapshot, market: MarketRow): void {
  const m = snapshot.market;
  const expected = { region: market.region, faction: market.faction, ruleset: market.ruleset } as Parameters<typeof sameMarket>[0];
  if (!sameMarket(m, expected) || m.houseId !== market.houseId || m.namespace !== market.namespace) {
    throw new MarketValidationError(
      `Snapshot from ${snapshot.provider} is for ${m.region}/${m.ruleset}/${m.faction} house ${m.houseId} (${m.namespace}), not ${market.label} (house ${market.houseId}, ${market.namespace}).`,
    );
  }
}

const CHUNK = 500;

/**
 * Enforce the provider's storage policy. Live-only providers (AHledger, AHPrice,
 * AuctionHouse.fyi) may never be written to the database; snapshot providers are
 * kept no longer than their limit (Blizzard and its mirrors: 30 days).
 */
export function retentionDays(provider: string, requestedDays: number): number {
  const policy = PROVIDER_POLICIES[provider as ProviderId];
  if (!policy) return requestedDays;
  if (policy.mode !== "snapshot") {
    throw new MarketValidationError(`${policy.label} data may not be stored (its terms allow caching only for the response's cache time).`);
  }
  return Math.min(requestedDays, storeLimitSeconds(policy) / 86_400);
}

/**
 * Store a snapshot idempotently: the same provider + market + observation time
 * is ignored the second time. Bid-only listings are kept but never priced.
 */
export async function ingestSnapshot(db: Db, market: MarketRow, snapshot: NormalizedSnapshot, ttlDays: number): Promise<IngestResult> {
  validateSnapshotMarket(snapshot, market);
  ttlDays = retentionDays(snapshot.provider, ttlDays);
  // Deduplicate listings by auction id; reject impossible quantities.
  const seen = new Set<string>();
  const valid = snapshot.listings.filter((l) => {
    if (seen.has(l.auctionId) || !(l.quantity > 0) || !Number.isSafeInteger(l.quantity)) return false;
    if (l.unitPrice !== null && !(Number.isSafeInteger(l.unitPrice) && l.unitPrice > 0)) return false;
    seen.add(l.auctionId);
    return true;
  });
  const result: IngestResult = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(sourceSnapshots)
      .values({
        provider: snapshot.provider,
        marketId: market.id,
        observedAt: snapshot.observedAt,
        fetchedAt: snapshot.fetchedAt,
        schemaVersion: snapshot.schemaVersion,
        kind: "full",
        listingCount: snapshot.listings.length,
        expiresAt: new Date(snapshot.observedAt.getTime() + ttlDays * 86_400_000),
      })
      .onConflictDoNothing()
      .returning({ id: sourceSnapshots.id });
    const snapshotId = inserted[0]?.id;
    if (snapshotId === undefined) return { status: "duplicate", snapshotId: null, listings: 0, items: 0, skipped: 0 };

    for (let i = 0; i < valid.length; i += CHUNK) {
      await tx.insert(marketListings).values(
        valid.slice(i, i + CHUNK).map((l) => ({
          snapshotId,
          itemId: l.itemId,
          variant: l.variant,
          auctionId: l.auctionId,
          unitPriceCopper: l.unitPrice,
          bidCopper: l.bid,
          quantity: l.quantity,
          timeLeft: l.timeLeft ?? null,
        })),
      );
    }
    const agg = new Map<number, { min: number; qty: number; count: number }>();
    for (const l of valid) {
      if (l.unitPrice === null) continue;
      const a = agg.get(l.itemId) ?? { min: Number.MAX_SAFE_INTEGER, qty: 0, count: 0 };
      a.min = Math.min(a.min, l.unitPrice);
      a.qty += l.quantity;
      a.count += 1;
      agg.set(l.itemId, a);
    }
    const priceRows = [...agg].map(([itemId, a]) => ({ snapshotId, itemId, minUnitPriceCopper: a.min, totalQuantity: a.qty, listingCount: a.count }));
    for (let i = 0; i < priceRows.length; i += CHUNK) await tx.insert(marketPrices).values(priceRows.slice(i, i + CHUNK));
    return { status: "ingested", snapshotId, listings: valid.length, items: agg.size, skipped: snapshot.listings.length - valid.length };
  });
  // Estimated sales against the previous snapshot. Separate from the price data so a failure never loses it.
  if (result.status === "ingested" && result.snapshotId !== null) {
    try {
      result.sales = await recordSalesEstimate(db, result.snapshotId, valid);
    } catch (err) {
      result.sales = { items: 0, sold: 0, skipped: `error: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  return result;
}

/** Store aggregate-only history points (one snapshot per observation time), idempotently. */
export async function ingestAggregates(db: Db, market: MarketRow, provider: string, points: AggregatePoint[], ttlDays: number): Promise<number> {
  ttlDays = retentionDays(provider, ttlDays);
  const byTime = new Map<number, AggregatePoint[]>();
  for (const p of points) {
    const list = byTime.get(p.observedAt.getTime()) ?? [];
    list.push(p);
    byTime.set(p.observedAt.getTime(), list);
  }
  let created = 0;
  for (const [t, pts] of byTime) {
    await db.transaction(async (tx) => {
      const observedAt = new Date(t);
      const inserted = await tx
        .insert(sourceSnapshots)
        .values({ provider, marketId: market.id, observedAt, fetchedAt: observedAt, schemaVersion: 1, kind: "aggregate", listingCount: 0, expiresAt: new Date(t + ttlDays * 86_400_000) })
        .onConflictDoNothing()
        .returning({ id: sourceSnapshots.id });
      const id = inserted[0]?.id;
      if (id === undefined) return;
      created++;
      await tx.insert(marketPrices).values(pts.map((p) => ({ snapshotId: id, itemId: p.itemId, minUnitPriceCopper: p.minUnitPrice, totalQuantity: p.totalQuantity, listingCount: p.listingCount })));
    });
  }
  return created;
}

/** Load the item and recipe catalog (reference data, not market prices). Upserts by id. */
export async function upsertCatalog(db: DbOrTx, data: Pick<FixtureData, "items" | "recipes">, source = "fixture"): Promise<void> {
  for (const i of data.items) {
    const values = {
      id: i.id,
      name: i.name,
      aliases: i.aliases.map((a) => a.toLowerCase()),
      category: i.category,
      vendorSellCopper: i.vendorSellCopper,
      vendorBuyCopper: i.vendorBuyCopper,
      stackSize: i.stackSize,
      isCommodity: i.stackSize > 1,
    };
    await db.insert(items).values(values).onConflictDoUpdate({ target: items.id, set: values });
  }
  for (const r of data.recipes) {
    const values = { id: r.id, name: r.name, profession: r.profession, skillRequired: r.skillRequired, outputItemId: r.outputItemId, outputQuantity: r.outputQuantity, source };
    await db.insert(recipes).values(values).onConflictDoUpdate({ target: recipes.id, set: values });
    for (const m of r.materials) {
      await db
        .insert(recipeMaterials)
        .values({ recipeId: r.id, itemId: m.itemId, quantity: m.quantity })
        .onConflictDoUpdate({ target: [recipeMaterials.recipeId, recipeMaterials.itemId], set: { quantity: m.quantity } });
    }
  }
}
