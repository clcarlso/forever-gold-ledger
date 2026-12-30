import { eq, inArray, isNotNull, sql } from "drizzle-orm";
import { alertRules, characters, inventoryPositions, items, listings, recipeMaterials, recipes, sourceSnapshots, transactions, watchlists, type Db } from "@fgl/db";
import type { FixtureData } from "./fixture";
import type { LiveMarket } from "./providers/live";
import { umbralRows, type UmbralMarketProvider } from "./providers/umbral-market";
import { int } from "./providers/live";

/**
 * The real item and recipe catalog, built from Umbral Market:
 * /items for our auction house (every item that has been listed there) and
 * /recipes (every profession recipe). Item ids are Blizzard's WoW: Forever ids.
 * Reference data only: no prices are stored.
 */
export interface CatalogItem {
  id: number;
  name: string;
  category: "trade-goods" | "consumable" | "gear" | "quest" | "other";
  stackSize: number;
  /** Blizzard item class and subclass, when known (see groups.ts). */
  itemClass?: number | null;
  itemSubclass?: number | null;
}

export interface CatalogRecipe {
  id: number;
  name: string;
  profession: string;
  skillRequired: number;
  outputItemId: number;
  outputQuantity: number;
  materials: { itemId: number; quantity: number }[];
}

export interface CatalogSyncResult {
  items: number;
  /** Reagents or products not seen on our auction house, added with a placeholder name. */
  placeholders: number;
  recipes: number;
  /** Recipes with no product item (most enchants), not stored. */
  skippedRecipes: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Blizzard item class ids: 0 consumable, 2 weapon, 4 armor, 5 reagent, 7 trade goods, 12 quest, 13 key. */
export function categoryOfClass(cls: number | null): CatalogItem["category"] {
  if (cls === 12 || cls === 13) return "quest";
  if (cls === 0) return "consumable";
  if (cls === 2 || cls === 4) return "gear";
  if (cls === 5 || cls === 7) return "trade-goods";
  return "other";
}

/** /items rows to catalog items, one per item id (variants share an id and a base name). */
export function parseUmbralCatalogItems(body: unknown): CatalogItem[] {
  const byId = new Map<number, CatalogItem>();
  for (const r of umbralRows(body)) {
    const id = int(r.id);
    const name = str(r.name).trim();
    if (id === null || id <= 0 || !name) continue;
    const plain = !str(r.bkey) && !str(r.sfx);
    if (byId.has(id) && !plain) continue; // keep the plain row's name ("Thorium Poleaxe", not "... of the Bear")
    const itemClass = int(r.cls);
    const category = categoryOfClass(itemClass);
    byId.set(id, { id, name, category, stackSize: category === "gear" ? 1 : 20, itemClass, itemSubclass: int(r.sub) });
  }
  return [...byId.values()];
}

/** /recipes to catalog recipes. Recipes without a product item (enchants) are left out. */
export function parseUmbralRecipes(body: unknown): { recipes: CatalogRecipe[]; skipped: number } {
  const list = Array.isArray(obj(body).recipes) ? (obj(body).recipes as unknown[]).map(obj) : [];
  const out = new Map<number, CatalogRecipe>();
  let skipped = 0;
  for (const r of list) {
    const id = int(r.recipe) ?? int(r.spell);
    const outputItemId = int(r.product);
    if (id === null || outputItemId === null || outputItemId <= 0) {
      skipped++;
      continue;
    }
    const materials = new Map<number, number>();
    for (const g of Array.isArray(r.reagents) ? (r.reagents as unknown[]) : []) {
      const [itemId, qty] = Array.isArray(g) ? g.map(int) : [null, null];
      if (itemId && qty && qty > 0) materials.set(itemId, (materials.get(itemId) ?? 0) + qty);
    }
    out.set(id, {
      id,
      name: str(r.name) || `Recipe ${id}`,
      profession: str(r.profession) || "unknown",
      skillRequired: int(r.skill) ?? int(r.yellow) ?? 1,
      outputItemId,
      outputQuantity: Math.max(1, int(r.qty) ?? 1),
      materials: [...materials].map(([itemId, quantity]) => ({ itemId, quantity })),
    });
  }
  return { recipes: [...out.values()], skipped };
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/**
 * Write the catalog in batches. Names, categories and stack sizes are
 * replaced; vendor prices from the sample data are cleared, real ones
 * (vendor-prices.ts) are kept. Recipes from the sample data stay
 * until purged (`pnpm db:purge-fixture`).
 */
export async function writeCatalog(db: Db, catalogItems: CatalogItem[], catalogRecipes: CatalogRecipe[]): Promise<{ placeholders: number }> {
  const known = new Set(catalogItems.map((i) => i.id));
  const missing = new Set<number>();
  for (const r of catalogRecipes) for (const id of [r.outputItemId, ...r.materials.map((m) => m.itemId)]) if (!known.has(id)) missing.add(id);
  const all: CatalogItem[] = [...catalogItems, ...[...missing].map((id) => ({ id, name: `Item ${id}`, category: "other" as const, stackSize: 20 }))];
  await db.transaction(async (tx) => {
    for (const part of chunks(all, 500)) {
      await tx
        .insert(items)
        .values(part.map((i) => ({ id: i.id, name: i.name, category: i.category, itemClass: i.itemClass ?? null, itemSubclass: i.itemSubclass ?? null, stackSize: i.stackSize, isCommodity: i.stackSize > 1, vendorSellCopper: 0, vendorBuyCopper: null })))
        .onConflictDoUpdate({
          target: items.id,
          // A placeholder never overwrites a real name already in the table.
          set: {
            name: sql`case when excluded.name like 'Item %' and ${items.name} not like 'Item %' then ${items.name} else excluded.name end`,
            category: sql`excluded.category`,
            // A placeholder (no class) keeps a class already stored.
            itemClass: sql`coalesce(excluded.item_class, ${items.itemClass})`,
            itemSubclass: sql`case when excluded.item_class is null then ${items.itemSubclass} else excluded.item_subclass end`,
            stackSize: sql`excluded.stack_size`,
            isCommodity: sql`excluded.is_commodity`,
            // Sample-data prices are cleared; real ones (vendor-prices.ts) stay.
            vendorSellCopper: sql`case when ${items.vendorSellSource} is null then 0 else ${items.vendorSellCopper} end`,
            vendorBuyCopper: sql`null`,
          },
        });
    }
    for (const part of chunks(catalogRecipes, 500)) {
      await tx
        .insert(recipes)
        .values(part.map((r) => ({ id: r.id, name: r.name, profession: r.profession, skillRequired: r.skillRequired, outputItemId: r.outputItemId, outputQuantity: r.outputQuantity, source: "umbral-market" })))
        .onConflictDoUpdate({
          target: recipes.id,
          set: { name: sql`excluded.name`, profession: sql`excluded.profession`, skillRequired: sql`excluded.skill_required`, outputItemId: sql`excluded.output_item_id`, outputQuantity: sql`excluded.output_quantity`, source: sql`excluded.source` },
        });
    }
    const mats = catalogRecipes.flatMap((r) => r.materials.map((m) => ({ recipeId: r.id, itemId: m.itemId, quantity: m.quantity })));
    for (const part of chunks(mats, 1000)) {
      await tx
        .insert(recipeMaterials)
        .values(part)
        .onConflictDoUpdate({ target: [recipeMaterials.recipeId, recipeMaterials.itemId], set: { quantity: sql`excluded.quantity` } });
    }
  });
  return { placeholders: missing.size };
}

/** Has the real catalog been loaded (any recipe from Umbral Market)? */
export async function catalogLoaded(db: Db): Promise<boolean> {
  const rows = await db.select({ id: recipes.id }).from(recipes).where(eq(recipes.source, "umbral-market")).limit(1);
  if (rows.length === 0) return false;
  // Catalogs loaded before quest items had their own category are loaded again once.
  const quest = await db.select({ id: items.id }).from(items).where(eq(items.category, "quest")).limit(1);
  if (quest.length === 0) return false;
  // ...and once more for catalogs loaded before item classes were kept (browsing by kind needs them).
  const classed = await db.select({ id: items.id }).from(items).where(isNotNull(items.itemClass)).limit(1);
  return classed.length > 0;
}

/** Download the catalog from Umbral Market (2 calls, plus /houses) and store it. */
export async function syncCatalogFromUmbral(db: Db, provider: UmbralMarketProvider, market: LiveMarket): Promise<CatalogSyncResult> {
  const catalogItems = parseUmbralCatalogItems(await provider.houseItems(market));
  const { recipes: catalogRecipes, skipped } = parseUmbralRecipes(await provider.recipes());
  if (!catalogItems.length) throw new Error("Umbral Market returned no items for this auction house");
  const { placeholders } = await writeCatalog(db, catalogItems, catalogRecipes);
  return { items: catalogItems.length, placeholders, recipes: catalogRecipes.length, skippedRecipes: skipped };
}

export interface FixturePurgeResult {
  snapshots: number;
  recipes: number;
  items: number[];
  /** Characters whose learned-recipe list lost sample recipe ids. */
  characters: number;
}

/** Ledger rows that still point at sample-only items or recipes: the purge stops instead of breaking them. */
export class FixtureInUseError extends Error {
  constructor(readonly references: string[]) {
    super(`Sample data is still used by your ledger: ${references.join("; ")}. Nothing was deleted.`);
    this.name = "FixtureInUseError";
  }
}

/**
 * Remove the bundled sample data from a database that now uses the real
 * catalog: sample snapshots and history, sample recipes, and sample items
 * that are not real WoW: Forever items (`realItemIds`). Ledger records
 * (transactions, positions, listings, cash) are never deleted; if one refers
 * to a sample-only item or recipe, nothing is deleted and the references are reported.
 */
export async function purgeFixtureData(db: Db, fixture: Pick<FixtureData, "items" | "recipes">, realItemIds: Set<number>): Promise<FixturePurgeResult> {
  return db.transaction(async (tx) => {
    // Sample recipe rows still marked as sample data. Some sample ids are also real recipe ids; the
    // catalog sync has already replaced those rows with the real recipe, so only the marked ones go.
    const sampleRows = (await tx.select({ id: recipes.id }).from(recipes).where(eq(recipes.source, "fixture"))).map((r) => r.id);
    // Every id the sample data used, for the ledger check and the learned-recipe lists.
    const fixtureRecipeIds = [...new Set([...sampleRows, ...fixture.recipes.map((r) => r.id)])];
    const sampleItemIds = fixture.items.map((i) => i.id).filter((id) => !realItemIds.has(id));
    const refs: string[] = [];
    if (fixtureRecipeIds.length) {
      const n = await tx.select({ id: transactions.id }).from(transactions).where(inArray(transactions.recipeId, fixtureRecipeIds));
      if (n.length) refs.push(`${n.length} ledger transaction(s) record crafts with sample recipes`);
    }
    if (sampleItemIds.length) {
      const checks: [string, Promise<unknown[]>][] = [
        ["ledger transaction(s)", tx.select({ id: transactions.id }).from(transactions).where(inArray(transactions.itemId, sampleItemIds))],
        ["inventory position(s)", tx.select({ id: inventoryPositions.itemId }).from(inventoryPositions).where(inArray(inventoryPositions.itemId, sampleItemIds))],
        ["auction listing(s) you recorded", tx.select({ id: listings.id }).from(listings).where(inArray(listings.itemId, sampleItemIds))],
        ["watchlist entr(ies)", tx.select({ id: watchlists.itemId }).from(watchlists).where(inArray(watchlists.itemId, sampleItemIds))],
        ["alert rule(s)", tx.select({ id: alertRules.id }).from(alertRules).where(inArray(alertRules.itemId, sampleItemIds))],
      ];
      for (const [label, q] of checks) {
        const n = (await q).length;
        if (n) refs.push(`${n} ${label} use sample-only items ${sampleItemIds.join(", ")}`);
      }
    }
    if (refs.length) throw new FixtureInUseError(refs);

    let characterCount = 0;
    if (fixtureRecipeIds.length) {
      const gone = new Set(fixtureRecipeIds);
      for (const c of await tx.select({ id: characters.id, known: characters.knownRecipeIds }).from(characters)) {
        const kept = c.known.filter((id) => !gone.has(id));
        if (kept.length !== c.known.length) {
          await tx.update(characters).set({ knownRecipeIds: kept }).where(eq(characters.id, c.id));
          characterCount++;
        }
      }
    }
    const snaps = await tx.delete(sourceSnapshots).where(eq(sourceSnapshots.provider, "fixture")).returning({ id: sourceSnapshots.id });
    const rs = sampleRows.length ? await tx.delete(recipes).where(inArray(recipes.id, sampleRows)).returning({ id: recipes.id }) : [];
    // Only sample items no remaining recipe uses (a real recipe never uses a made-up item, but check anyway).
    const used = sampleItemIds.length
      ? new Set([
          ...(await tx.select({ id: recipes.outputItemId }).from(recipes).where(inArray(recipes.outputItemId, sampleItemIds))).map((r) => r.id),
          ...(await tx.select({ id: recipeMaterials.itemId }).from(recipeMaterials).where(inArray(recipeMaterials.itemId, sampleItemIds))).map((r) => r.id),
        ])
      : new Set<number>();
    const deletable = sampleItemIds.filter((id) => !used.has(id));
    if (deletable.length) await tx.delete(items).where(inArray(items.id, deletable));
    return { snapshots: snaps.length, recipes: rs.length, items: deletable, characters: characterCount };
  });
}
