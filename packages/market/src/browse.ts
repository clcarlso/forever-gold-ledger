import { and, eq, gte, inArray, lt, ne, notInArray, sql } from "drizzle-orm";
import { items, marketPrices, sourceSnapshots, type DbOrTx } from "@fgl/db";
import { GROUP_SUBTYPES, ITEM_GROUPS, groupOf, type ItemGroupKey } from "./groups";
import type { MarketContext } from "./service";

/**
 * price cheapest first, priceDesc priciest first, deal furthest under usual,
 * over furthest over usual, supply most units listed, value most gold listed
 * (price × units), name A to Z.
 */
export type BrowseSort = "price" | "priceDesc" | "deal" | "over" | "supply" | "value" | "name";

export interface BrowseRow {
  id: number;
  name: string;
  /** Lowest buyout per unit now, in copper; null when nothing is listed. */
  price: number | null;
  /** Units listed now. */
  quantity: number;
  /** Median lowest price over the last USUAL_DAYS days; null without history. */
  usual: number | null;
  /** Now vs usual in basis points (−1500 = 15% under usual); null when either is missing. */
  vsUsualBps: number | null;
}

/** A category, or "all" for every item in any category (the cross-category bargain list). */
export type BrowseGroupKey = ItemGroupKey | "all";

export interface BrowseResult {
  group: BrowseGroupKey;
  sort: BrowseSort;
  /** Every item in the group, listed now or not. */
  total: number;
  /** Items in the group with listings now. */
  listed: number;
  page: number;
  pages: number;
  rows: BrowseRow[];
  /** Names of items in the group with nothing listed now (only on the last page). */
  notListed: string[];
  /** The subtype filter applied (item subclass), if any. */
  subclass: number | null;
  /** Items listed now per subtype of the whole group (before the filter), for groups that have subtypes. */
  subtypeCounts: Map<number, number>;
}

export const BROWSE_PAGE_SIZE = 10;
export const USUAL_DAYS = 7;
/** "Best deals" ranks at most this many items (the most listed): enough for any material group. */
const DEAL_RANK_LIMIT = 400;

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Below this much under usual (in basis points) an item counts as cheap, above the same over as dear. */
export const USUAL_BAND_BPS = 1000;

const usualCache = new Map<string, Map<number, number>>();

/**
 * Each item's usual price: the median of its hourly lowest prices over the
 * last USUAL_DAYS days, from three observations at least (so one odd hour is
 * not "usual"). One query for any number of items; without `itemIds` it
 * covers the whole market and is kept for the snapshot it was worked out at.
 */
export async function usualPrices(
  db: DbOrTx,
  ctx: Pick<MarketContext, "market" | "snapshot" | "now">,
  opts: { itemIds?: number[]; exclude?: string[] } = {},
): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (opts.itemIds && !opts.itemIds.length) return out;
  const key = opts.itemIds ? null : `${ctx.market.id}:${ctx.snapshot?.id ?? "none"}:${(opts.exclude ?? []).join(",")}`;
  if (key && usualCache.has(key)) return usualCache.get(key)!;
  const since = new Date(ctx.now.getTime() - USUAL_DAYS * 86_400_000);
  const until = new Date(ctx.now.getTime() + 60_000);
  const usual = sql<number>`floor(percentile_cont(0.5) within group (order by ${marketPrices.minUnitPriceCopper}))`.mapWith(Number);
  const where = (ids?: number[]) =>
    and(
      eq(sourceSnapshots.marketId, ctx.market.id),
      gte(sourceSnapshots.observedAt, since),
      lt(sourceSnapshots.observedAt, until),
      sql`${marketPrices.minUnitPriceCopper} > 0`,
      opts.exclude?.length ? notInArray(sourceSnapshots.provider, opts.exclude) : undefined,
      ids ? inArray(marketPrices.itemId, ids) : undefined,
    );
  const parts = opts.itemIds ? chunks(opts.itemIds, 1000) : [undefined];
  for (const ids of parts) {
    const rows = await db
      .select({ itemId: marketPrices.itemId, usual })
      .from(marketPrices)
      .innerJoin(sourceSnapshots, eq(marketPrices.snapshotId, sourceSnapshots.id))
      .where(where(ids))
      .groupBy(marketPrices.itemId)
      .having(sql`count(*) >= 3`);
    for (const r of rows) out.set(r.itemId, r.usual);
  }
  if (key) {
    usualCache.clear();
    usualCache.set(key, out);
  }
  return out;
}

const vsBps = (price: number | null, usual: number | null) => (usual && price !== null ? Math.round(((price - usual) / usual) * 10_000) : null);

/**
 * Every item of one kind (ores, bars, herbs...) with its price now from the
 * latest stored snapshot, units listed, and how that compares with its usual
 * price. Items with nothing listed sort last.
 */
export async function browseGroup(
  db: DbOrTx,
  ctx: Pick<MarketContext, "market" | "snapshot" | "now">,
  group: BrowseGroupKey,
  opts: { sort?: BrowseSort; page?: number; exclude?: string[]; subclass?: number | null } = {},
): Promise<BrowseResult> {
  const sort = opts.sort ?? "price";
  const all = await db
    .select({ id: items.id, name: items.name, itemClass: items.itemClass, itemSubclass: items.itemSubclass })
    .from(items)
    .where(ne(items.category, "quest"));
  const inGroup = all.filter((i) => !i.name.startsWith("Item ") && (group === "all" ? groupOf(i) !== null : groupOf(i) === group));
  const subclass = group !== "all" && GROUP_SUBTYPES[group] && typeof opts.subclass === "number" ? opts.subclass : null;

  const now = new Map<number, { price: number; quantity: number }>();
  if (ctx.snapshot && inGroup.length) {
    for (const part of chunks(inGroup.map((m) => m.id), 1000)) {
      const rows = await db
        .select({ itemId: marketPrices.itemId, min: marketPrices.minUnitPriceCopper, qty: marketPrices.totalQuantity })
        .from(marketPrices)
        .where(and(eq(marketPrices.snapshotId, ctx.snapshot.id), inArray(marketPrices.itemId, part)));
      for (const r of rows) now.set(r.itemId, { price: r.min, quantity: r.qty });
    }
  }
  const subtypeCounts = new Map<number, number>();
  if (group !== "all" && GROUP_SUBTYPES[group]) {
    for (const i of inGroup) if (now.has(i.id) && i.itemSubclass !== null) subtypeCounts.set(i.itemSubclass, (subtypeCounts.get(i.itemSubclass) ?? 0) + 1);
  }
  const members = subclass === null ? inGroup : inGroup.filter((i) => i.itemSubclass === subclass);
  const rows: BrowseRow[] = members.map((m) => ({ id: m.id, name: m.name, price: now.get(m.id)?.price ?? null, quantity: now.get(m.id)?.quantity ?? 0, usual: null, vsUsualBps: null }));
  const listed = rows.filter((r) => r.price !== null);
  const unlisted = rows.filter((r) => r.price === null).sort((a, b) => a.name.localeCompare(b.name));

  const addUsual = async (subset: BrowseRow[]) => {
    if (!subset.length) return;
    const usual = await usualPrices(db, ctx, { itemIds: subset.map((r) => r.id), exclude: opts.exclude });
    for (const r of subset) {
      r.usual = usual.get(r.id) ?? null;
      r.vsUsualBps = vsBps(r.price, r.usual);
    }
  };

  const byName = (a: BrowseRow, b: BrowseRow) => a.name.localeCompare(b.name);
  const vsUsualSort = sort === "deal" || sort === "over";
  if (vsUsualSort) {
    await addUsual([...listed].sort((a, b) => b.quantity - a.quantity).slice(0, DEAL_RANK_LIMIT));
    const dir = sort === "deal" ? 1 : -1;
    // Items without a usual price go last either way.
    listed.sort((a, b) => (a.vsUsualBps === null ? Infinity : dir * a.vsUsualBps) - (b.vsUsualBps === null ? Infinity : dir * b.vsUsualBps) || byName(a, b));
  } else if (sort === "priceDesc") listed.sort((a, b) => b.price! - a.price! || byName(a, b));
  else if (sort === "value") listed.sort((a, b) => b.price! * b.quantity - a.price! * a.quantity || byName(a, b));
  else if (sort === "supply") listed.sort((a, b) => b.quantity - a.quantity || byName(a, b));
  else if (sort === "name") listed.sort(byName);
  else listed.sort((a, b) => a.price! - b.price! || byName(a, b));

  const pages = Math.max(1, Math.ceil(listed.length / BROWSE_PAGE_SIZE));
  const page = Math.min(Math.max(0, opts.page ?? 0), pages - 1);
  const shown = listed.slice(page * BROWSE_PAGE_SIZE, (page + 1) * BROWSE_PAGE_SIZE);
  if (!vsUsualSort) await addUsual(shown);
  return { group, sort, total: rows.length, listed: listed.length, page, pages, rows: shown, notListed: page === pages - 1 ? unlisted.map((r) => r.name) : [], subclass, subtypeCounts };
}

export interface GroupSummary {
  group: ItemGroupKey;
  /** Items in the group with listings now. */
  listed: number;
  /** Of those, how many are 10% or more under / over their usual price. */
  below: number;
  over: number;
  /** Median of the listed items' "now vs usual" (bps); null when none has a usual price yet. */
  vsUsualBps: number | null;
  /** Gold on the AH in this group now: lowest price × units, summed (copper). */
  value: number;
  /** The group's item with the most gold listed (its icon stands for the group). */
  top: { id: number; name: string } | null;
  /** The item furthest under its usual price, if any is 10% or more under. */
  bargain: { id: number; name: string; vsUsualBps: number } | null;
}

export interface MarketOverview {
  groups: GroupSummary[];
  /** Items listed now, in any group. */
  listed: number;
  below: number;
  over: number;
}

/**
 * The whole auction house at a glance, one line per category: how many items
 * are up, how their prices compare with usual and how many are cheap now.
 * Groups come in menu order (ITEM_GROUPS).
 */
export async function marketOverview(db: DbOrTx, ctx: Pick<MarketContext, "market" | "snapshot" | "now">, opts: { exclude?: string[] } = {}): Promise<MarketOverview> {
  const all = await db
    .select({ id: items.id, name: items.name, itemClass: items.itemClass, itemSubclass: items.itemSubclass })
    .from(items)
    .where(ne(items.category, "quest"));
  const now = new Map<number, { price: number; quantity: number }>();
  if (ctx.snapshot) {
    const rows = await db
      .select({ itemId: marketPrices.itemId, min: marketPrices.minUnitPriceCopper, qty: marketPrices.totalQuantity })
      .from(marketPrices)
      .where(eq(marketPrices.snapshotId, ctx.snapshot.id));
    for (const r of rows) now.set(r.itemId, { price: r.min, quantity: r.qty });
  }
  const usual = ctx.snapshot ? await usualPrices(db, ctx, { exclude: opts.exclude }) : new Map<number, number>();
  const byGroup = new Map<ItemGroupKey, { id: number; name: string; value: number; bps: number | null }[]>();
  for (const i of all) {
    const p = now.get(i.id);
    if (!p || p.price <= 0 || i.name.startsWith("Item ")) continue;
    const gk = groupOf(i);
    if (!gk) continue;
    const list = byGroup.get(gk) ?? [];
    list.push({ id: i.id, name: i.name, value: p.price * p.quantity, bps: vsBps(p.price, usual.get(i.id) ?? null) });
    byGroup.set(gk, list);
  }
  const groups = ITEM_GROUPS.map((gr): GroupSummary => {
    const list = byGroup.get(gr.key) ?? [];
    const bps = list.map((x) => x.bps).filter((b): b is number => b !== null).sort((a, b) => a - b);
    const mid = bps.length >> 1;
    const cheapest = list.filter((x) => x.bps !== null && x.bps <= -USUAL_BAND_BPS).sort((a, b) => a.bps! - b.bps!)[0];
    const top = [...list].sort((a, b) => b.value - a.value)[0];
    return {
      group: gr.key,
      listed: list.length,
      below: list.filter((x) => x.bps !== null && x.bps <= -USUAL_BAND_BPS).length,
      over: list.filter((x) => x.bps !== null && x.bps >= USUAL_BAND_BPS).length,
      vsUsualBps: bps.length ? (bps.length % 2 ? bps[mid]! : Math.round((bps[mid - 1]! + bps[mid]!) / 2)) : null,
      value: list.reduce((s, x) => s + x.value, 0),
      top: top ? { id: top.id, name: top.name } : null,
      bargain: cheapest ? { id: cheapest.id, name: cheapest.name, vsUsualBps: cheapest.bps! } : null,
    };
  });
  return {
    groups,
    listed: groups.reduce((s, x) => s + x.listed, 0),
    below: groups.reduce((s, x) => s + x.below, 0),
    over: groups.reduce((s, x) => s + x.over, 0),
  };
}
