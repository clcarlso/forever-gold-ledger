import { and, eq, inArray, ne } from "drizzle-orm";
import { items, marketPrices, type DbOrTx } from "@fgl/db";
import { median } from "@fgl/engine";
import { groupOf, type ItemGroupKey } from "./groups";
import { getHistory } from "./repository";
import type { MarketContext } from "./service";

export type BrowseSort = "price" | "supply" | "deal" | "name";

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

export interface BrowseResult {
  group: ItemGroupKey;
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
}

export const BROWSE_PAGE_SIZE = 20;
export const USUAL_DAYS = 7;
/** "Best deals" ranks at most this many items (the most listed): enough for any material group. */
const DEAL_RANK_LIMIT = 400;

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/**
 * Every item of one kind (ores, bars, herbs...) with its price now from the
 * latest stored snapshot, units listed, and how that compares with its usual
 * price. Items with nothing listed sort last.
 */
export async function browseGroup(
  db: DbOrTx,
  ctx: Pick<MarketContext, "market" | "snapshot" | "now">,
  group: ItemGroupKey,
  opts: { sort?: BrowseSort; page?: number; exclude?: string[] } = {},
): Promise<BrowseResult> {
  const sort = opts.sort ?? "price";
  const all = await db
    .select({ id: items.id, name: items.name, itemClass: items.itemClass, itemSubclass: items.itemSubclass })
    .from(items)
    .where(ne(items.category, "quest"));
  const members = all.filter((i) => !i.name.startsWith("Item ") && groupOf(i) === group);

  const now = new Map<number, { price: number; quantity: number }>();
  if (ctx.snapshot && members.length) {
    for (const part of chunks(members.map((m) => m.id), 1000)) {
      const rows = await db
        .select({ itemId: marketPrices.itemId, min: marketPrices.minUnitPriceCopper, qty: marketPrices.totalQuantity })
        .from(marketPrices)
        .where(and(eq(marketPrices.snapshotId, ctx.snapshot.id), inArray(marketPrices.itemId, part)));
      for (const r of rows) now.set(r.itemId, { price: r.min, quantity: r.qty });
    }
  }
  const rows: BrowseRow[] = members.map((m) => ({ id: m.id, name: m.name, price: now.get(m.id)?.price ?? null, quantity: now.get(m.id)?.quantity ?? 0, usual: null, vsUsualBps: null }));
  const listed = rows.filter((r) => r.price !== null);
  const unlisted = rows.filter((r) => r.price === null).sort((a, b) => a.name.localeCompare(b.name));

  const addUsual = async (subset: BrowseRow[]) => {
    if (!subset.length) return;
    const since = new Date(ctx.now.getTime() - USUAL_DAYS * 86_400_000);
    const until = new Date(ctx.now.getTime() + 60_000);
    const history = await getHistory(db, ctx.market.id, subset.map((r) => r.id), since, until, opts.exclude);
    for (const r of subset) {
      const prices = (history.get(r.id) ?? []).map((p) => p.minUnitPrice).filter((p) => p > 0);
      // Three observations at least, so one odd hour is not "usual".
      r.usual = prices.length >= 3 ? median(prices) : null;
      r.vsUsualBps = r.usual && r.price !== null ? Math.round(((r.price - r.usual) / r.usual) * 10_000) : null;
    }
  };

  const byName = (a: BrowseRow, b: BrowseRow) => a.name.localeCompare(b.name);
  if (sort === "deal") {
    await addUsual([...listed].sort((a, b) => b.quantity - a.quantity).slice(0, DEAL_RANK_LIMIT));
    listed.sort((a, b) => (a.vsUsualBps ?? Infinity) - (b.vsUsualBps ?? Infinity) || byName(a, b));
  } else if (sort === "supply") listed.sort((a, b) => b.quantity - a.quantity || byName(a, b));
  else if (sort === "name") listed.sort(byName);
  else listed.sort((a, b) => a.price! - b.price! || byName(a, b));

  const pages = Math.max(1, Math.ceil(listed.length / BROWSE_PAGE_SIZE));
  const page = Math.min(Math.max(0, opts.page ?? 0), pages - 1);
  const shown = listed.slice(page * BROWSE_PAGE_SIZE, (page + 1) * BROWSE_PAGE_SIZE);
  if (sort !== "deal") await addUsual(shown);
  return { group, sort, total: rows.length, listed: listed.length, page, pages, rows: shown, notListed: page === pages - 1 ? unlisted.map((r) => r.name) : [] };
}
