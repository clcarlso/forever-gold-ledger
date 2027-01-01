import { and, asc, eq, gte, ilike, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { dataSyncs, gearItems, gearSuffixes, itemSources, marketListings, quests, type Db, type DbOrTx } from "@fgl/db";
import { suffixStats, type GearItem, type GearSource, type GearSuffix, type GearTables, type Stats } from "./gear-data";
import { QuestBook } from "./quest-chain";
import { buildSources, type GameSources, type ItemSources, type QuestData, type QuestSource } from "./quest-data";

/** Saving and reading the game data behind /character and /source. */

const REFRESH_DAYS = 7;
/** Raised when what is stored per item changes, so a bot with the old kind downloads again. */
const GEAR_KEY = "gear-2";
const CHUNK = 500;

async function lastSync(db: DbOrTx, key: string): Promise<Date | null> {
  const [row] = await db.select().from(dataSyncs).where(eq(dataSyncs.key, key));
  return row?.syncedAt ?? null;
}

async function due(db: DbOrTx, key: string, now: Date): Promise<boolean> {
  const at = await lastSync(db, key);
  return !at || now.getTime() - at.getTime() > REFRESH_DAYS * 86_400_000;
}

const mark = (db: DbOrTx, key: string, at: Date) => db.insert(dataSyncs).values({ key, syncedAt: at }).onConflictDoUpdate({ target: dataSyncs.key, set: { syncedAt: at } });

function chunks<T>(list: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
}

export async function saveSources(db: Db, s: GameSources, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(quests);
    await tx.delete(itemSources);
    for (const part of chunks([...s.quests.values()])) await tx.insert(quests).values(part.map((q) => ({ id: q.id, name: q.name, data: q })));
    for (const part of chunks([...s.items])) await tx.insert(itemSources).values(part.map(([itemId, d]) => ({ itemId, name: d.name, data: d })));
    await mark(tx, "sources", now);
  });
}

export async function saveGear(db: Db, g: GearTables, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(gearItems);
    await tx.delete(gearSuffixes);
    for (const part of chunks([...g.items.values()]))
      await tx.insert(gearItems).values(part.map((i) => ({ itemId: i.id, name: i.name, itemClass: i.itemClass, subclass: i.subclass, slot: i.slot, quality: i.quality, requiredLevel: i.requiredLevel, data: i })));
    for (const part of chunks([...g.suffixes.values()])) await tx.insert(gearSuffixes).values(part.map((x) => ({ id: x.id, data: x })));
    await mark(tx, GEAR_KEY, now);
  });
}

/**
 * Refresh quests and item sources when they are over a week old. The community
 * part is saved first on a new install, because reading Blizzard's 7,000 quest
 * pages takes a few minutes. Returns null when nothing was due.
 */
export async function syncSources(db: Db, source: QuestSource, now: Date = new Date()): Promise<{ quests: number; items: number; blizzardQuests: number } | null> {
  if (!(await due(db, "sources", now))) return null;
  const { questie, areas } = await source.community();
  if (!questie.tables.quest.size || !questie.tables.item.size) throw new Error("QuestieDB came back empty");
  // Dated in the past, so a failed second step is tried again in an hour.
  if (!(await lastSync(db, "sources"))) await saveSources(db, buildSources(questie, areas, []), new Date(0));
  const pages = await source.blizzard();
  const all = buildSources(questie, areas, pages);
  await saveSources(db, all, now);
  return { quests: all.quests.size, items: all.items.size, blizzardQuests: pages.length };
}

/** Refresh gear stats when they are over a week old. Returns null when nothing was due. */
export async function syncGear(db: Db, source: GearSource, now: Date = new Date()): Promise<{ items: number; suffixes: number } | null> {
  if (!(await due(db, GEAR_KEY, now))) return null;
  const g = await source.load();
  await saveGear(db, g, now);
  return { items: g.items.size, suffixes: g.suffixes.size };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const books = new WeakMap<object, { at: number; book: QuestBook }>();

/** Every quest, kept in memory until the next refresh. Null before the first download. */
export async function questBook(db: Db): Promise<QuestBook | null> {
  const at = (await lastSync(db, "sources"))?.getTime();
  if (at === undefined) return null;
  const hit = books.get(db);
  if (hit?.at === at) return hit.book;
  const rows = await db.select({ id: quests.id, data: quests.data }).from(quests);
  const book = new QuestBook(new Map(rows.map((r) => [r.id, r.data as QuestData])));
  books.set(db, { at, book });
  return book;
}

export async function itemSourcesOf(db: DbOrTx, itemIds: number[]): Promise<Map<number, ItemSources>> {
  if (!itemIds.length) return new Map();
  const rows = await db.select().from(itemSources).where(inArray(itemSources.itemId, itemIds));
  return new Map(rows.map((r) => [r.itemId, r.data as ItemSources]));
}

const likeText = (q: string) => q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);

/** Items with a known source and quests whose names contain the text, best matches first. */
export async function searchSources(db: DbOrTx, query: string, limit = 25): Promise<{ kind: "item" | "quest"; id: number; name: string; level: number | null; side: string | null }[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const like = `%${likeText(q)}%`;
  const rank = (name: typeof itemSources.name | typeof quests.name) => sql<number>`case when lower(${name}) = ${q} then 0 when lower(${name}) like ${`${likeText(q)}%`} then 1 else 2 end`;
  const [items, found] = await Promise.all([
    db.select({ id: itemSources.itemId, name: itemSources.name, rank: rank(itemSources.name) }).from(itemSources).where(ilike(itemSources.name, like)).orderBy(rank(itemSources.name), asc(itemSources.name)).limit(limit),
    db.select({ id: quests.id, name: quests.name, data: quests.data, rank: rank(quests.name) }).from(quests).where(ilike(quests.name, like)).orderBy(rank(quests.name), asc(quests.name)).limit(limit),
  ]);
  return [
    ...items.map((i) => ({ kind: "item" as const, id: i.id, name: i.name, level: null, side: null, rank: i.rank })),
    ...found.map((x) => ({ kind: "quest" as const, id: x.id, name: x.name, level: (x.data as QuestData).level, side: (x.data as QuestData).side, rank: x.rank })),
  ]
    .sort((a, b) => Number(a.rank) - Number(b.rank))
    .slice(0, limit)
    .map(({ rank: _, ...r }) => r);
}

export async function gearByIds(db: DbOrTx, ids: number[]): Promise<Map<number, GearItem>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: gearItems.itemId, data: gearItems.data }).from(gearItems).where(inArray(gearItems.itemId, ids));
  return new Map(rows.map((r) => [r.id, r.data as GearItem]));
}

export async function gearReady(db: DbOrTx): Promise<boolean> {
  return (await lastSync(db, GEAR_KEY)) !== null;
}

/** Which gear to look for: pairs of item class and the subclasses a character can use. */
export interface GearFilter {
  minLevel: number;
  maxLevel: number;
  weapons: number[];
  armor: number[];
}

export interface GearListing {
  item: GearItem;
  /** The item's name with its suffix. */
  name: string;
  stats: Stats;
  /** False: Blizzard publishes no stats for it, so it can't be compared. */
  known: boolean;
  /** Cheapest buyout. */
  price: number;
}

/** Bonus list ids in a stored listing variant (see variantKey in blizzard.ts). */
export function variantBonuses(variant: string): number[] {
  if (!variant) return [];
  try {
    const pairs = JSON.parse(variant) as [string, unknown][];
    const list = pairs.find(([k]) => k === "bonus_lists")?.[1];
    return Array.isArray(list) ? list.filter((n): n is number => typeof n === "number") : [];
  } catch {
    return [];
  }
}

/** Stats of an item with the suffixes in `bonuses`; not known for a Classic item without one. */
export function withSuffixes(item: GearItem, bonuses: number[], suffixes: ReadonlyMap<number, GearSuffix>): { name: string; stats: Stats; known: boolean } {
  const found = bonuses.flatMap((b) => suffixes.get(b) ?? []);
  const stats: Stats = { ...item.stats };
  for (const s of found) for (const [k, v] of Object.entries(suffixStats(s, item.budget))) stats[k] = (stats[k] ?? 0) + v;
  return { name: [item.name, ...found.map((s) => s.name).filter(Boolean)].join(" "), stats, known: item.known || found.length > 0 };
}

const filterSql = (f: GearFilter) =>
  and(
    gte(gearItems.requiredLevel, f.minLevel),
    lte(gearItems.requiredLevel, f.maxLevel),
    or(and(eq(gearItems.itemClass, 2), inArray(gearItems.subclass, f.weapons.length ? f.weapons : [-1])), and(eq(gearItems.itemClass, 4), inArray(gearItems.subclass, f.armor.length ? f.armor : [-1]))),
  );

/** Gear with a buyout in a snapshot, one entry per item and suffix at its cheapest price. */
export async function listedGear(db: DbOrTx, snapshotId: number, f: GearFilter): Promise<GearListing[]> {
  const wanted = new Map((await db.select({ id: gearItems.itemId, data: gearItems.data }).from(gearItems).where(filterSql(f))).map((r) => [r.id, r.data as GearItem]));
  // Grouped without the item data: a snapshot holds about 250,000 listings.
  const rows = await db
    .select({ id: marketListings.itemId, variant: marketListings.variant, price: sql<string>`min(${marketListings.unitPriceCopper})` })
    .from(marketListings)
    .where(and(eq(marketListings.snapshotId, snapshotId), isNotNull(marketListings.unitPriceCopper)))
    .groupBy(marketListings.itemId, marketListings.variant);
  const suffixes = new Map((await db.select().from(gearSuffixes)).map((r) => [r.id, r.data as GearSuffix]));
  const best = new Map<string, GearListing>();
  for (const r of rows) {
    const item = wanted.get(r.id);
    if (!item || item.showOnly) continue;
    const seen = withSuffixes(item, variantBonuses(r.variant), suffixes);
    const price = Number(r.price);
    const key = `${r.id}:${seen.name}`;
    const old = best.get(key);
    if (!old || price < old.price) best.set(key, { item, ...seen, price });
  }
  return [...best.values()];
}

/** One item for a stats list: what the tables say, and each random suffix listed now, cheapest first. */
export interface GearDetail {
  item: GearItem;
  /** Empty when the item is listed without a suffix, or not at all. */
  versions: { suffix: string; stats: Stats; price: number }[];
}

export async function gearDetails(db: DbOrTx, snapshotId: number | null, ids: number[]): Promise<Map<number, GearDetail>> {
  const gear = await gearByIds(db, ids);
  const out = new Map([...gear].map(([id, item]): [number, GearDetail] => [id, { item, versions: [] }]));
  if (snapshotId === null || !gear.size) return out;
  const rows = await db
    .select({ id: marketListings.itemId, variant: marketListings.variant, price: sql<string>`min(${marketListings.unitPriceCopper})` })
    .from(marketListings)
    .where(and(eq(marketListings.snapshotId, snapshotId), inArray(marketListings.itemId, [...gear.keys()]), isNotNull(marketListings.unitPriceCopper)))
    .groupBy(marketListings.itemId, marketListings.variant);
  const bonuses = new Map(rows.map((r) => [r, variantBonuses(r.variant)]));
  const wanted = [...new Set([...bonuses.values()].flat())];
  const suffixes = wanted.length ? new Map((await db.select().from(gearSuffixes).where(inArray(gearSuffixes.id, wanted))).map((r) => [r.id, r.data as GearSuffix])) : new Map<number, GearSuffix>();
  for (const [r, list] of bonuses) {
    const d = out.get(r.id)!;
    const suffix = list.flatMap((b) => suffixes.get(b)?.name || []).join(" ");
    if (!suffix) continue;
    const price = Number(r.price);
    const old = d.versions.find((v) => v.suffix === suffix);
    if (!old) d.versions.push({ suffix, stats: withSuffixes(d.item, list, suffixes).stats, price });
    else if (price < old.price) old.price = price;
  }
  for (const d of out.values()) d.versions.sort((a, b) => a.price - b.price);
  return out;
}

/** Gear some quest gives, for a level range. */
export async function questGear(db: DbOrTx, f: GearFilter): Promise<{ item: GearItem; sources: ItemSources }[]> {
  const rows = await db
    .select({ data: gearItems.data, sources: itemSources.data })
    .from(gearItems)
    .innerJoin(itemSources, eq(itemSources.itemId, gearItems.itemId))
    .where(and(filterSql(f), sql`jsonb_array_length(${itemSources.data}->'quests') > 0`));
  return rows.map((r) => ({ item: r.data as GearItem, sources: r.sources as ItemSources })).filter((r) => !r.item.showOnly);
}

/** Cheapest buyout per unit of an item in a snapshot; null when none is listed. */
export async function cheapestListing(db: DbOrTx, snapshotId: number, itemId: number): Promise<number | null> {
  const [row] = await db
    .select({ price: sql<string | null>`min(${marketListings.unitPriceCopper})` })
    .from(marketListings)
    .where(and(eq(marketListings.snapshotId, snapshotId), eq(marketListings.itemId, itemId)));
  return row?.price === null || row?.price === undefined ? null : Number(row.price);
}
