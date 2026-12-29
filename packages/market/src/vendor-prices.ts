import { inArray, isNull, lt, or } from "drizzle-orm";
import { items, type Db } from "@fgl/db";

/**
 * What a vendor pays per unit, for /deals and Vendor flips. No auction source
 * carries it, so it comes from the game's own item table (ItemSparse), which
 * Wago Tools publishes as a CSV per game version; its robots.txt and llms.txt
 * allow these CSV downloads (https://wago.tools/llms.txt).
 *
 * Forever's table (product "wowf") lacks about 40% of the items on the auction
 * house, as does Blizzard's item API: old greens and blues. Those come from
 * Classic Era's table when the name matches too. Checked 2026-12-29: 99% of
 * the items in both tables have the same price, but a stand-in can be wrong,
 * so it is stored as "classic" and shown as "check in game".
 */
export const WAGO_FOREVER_CSV = "https://wago.tools/db2/ItemSparse/csv?product=wowf";
export const WAGO_CLASSIC_CSV = "https://wago.tools/db2/ItemSparse/csv?product=wow_classic_era";

export type VendorSellSource = "forever" | "classic";

export interface VendorPriceRow {
  name: string;
  /** Copper per unit; 0 = vendors don't buy it. */
  sell: number;
}

/** Records of a CSV text (quoted fields may hold commas, quotes and line breaks). */
export function* csvRecords(text: string): Generator<string[]> {
  let row: string[] = [];
  let i = 0;
  while (i < text.length) {
    let field = "";
    if (text[i] === '"') {
      i++;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) throw new Error("CSV ends inside a quoted field");
        field += text.slice(i, q);
        i = q + 1;
        if (text[i] !== '"') break;
        field += '"';
        i++;
      }
    } else {
      const start = i;
      while (i < text.length && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") i++;
      field = text.slice(start, i);
    }
    row.push(field);
    if (text[i] === ",") {
      i++;
      if (i < text.length) continue;
      row.push("");
    }
    if (text[i] === "\r") i++;
    if (text[i] === "\n") i++;
    yield row;
    row = [];
  }
}

/** ItemSparse CSV to name and vendor price by item id. */
export function parseItemSparse(text: string): Map<number, VendorPriceRow> {
  const out = new Map<number, VendorPriceRow>();
  let cols: { id: number; name: number; sell: number } | null = null;
  for (const r of csvRecords(text)) {
    if (!cols) {
      cols = { id: r.indexOf("ID"), name: r.indexOf("Display_lang"), sell: r.indexOf("SellPrice") };
      if (Object.values(cols).some((c) => c < 0)) throw new Error("The item table has no ID, Display_lang or SellPrice column");
      continue;
    }
    const id = Number(r[cols.id]);
    const sell = Number(r[cols.sell]);
    if (Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(sell) && sell >= 0) out.set(id, { name: r[cols.name] ?? "", sell });
  }
  return out;
}

export interface VendorPriceTables {
  forever: Map<number, VendorPriceRow>;
  classic: Map<number, VendorPriceRow>;
}

export interface VendorPriceSource {
  load(): Promise<VendorPriceTables>;
}

/** Two downloads, about 14 MB together. */
export class WagoVendorPrices implements VendorPriceSource {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  private async table(url: string): Promise<Map<number, VendorPriceRow>> {
    const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`Wago Tools returned ${res.status}`);
    return parseItemSparse(await res.text());
  }

  async load(): Promise<VendorPriceTables> {
    const forever = await this.table(WAGO_FOREVER_CSV);
    // An empty table is a broken answer, not a game where vendors buy nothing.
    if (!forever.size) throw new Error("Wago Tools returned an empty item table");
    return { forever, classic: await this.table(WAGO_CLASSIC_CSV) };
  }
}

export interface VendorPriceSyncResult {
  forever: number;
  classic: number;
  /** Items in neither table: never shown as a vendor flip. */
  unknown: number;
}

/**
 * Refresh every item's vendor price when any item was not checked in the last
 * week (or never: new items, first start). Returns null when nothing was due.
 */
export async function syncVendorPrices(db: Db, source: VendorPriceSource, now: Date = new Date(), refreshDays = 7): Promise<VendorPriceSyncResult | null> {
  const cutoff = new Date(now.getTime() - refreshDays * 86_400_000);
  const due = await db.select({ id: items.id }).from(items).where(or(isNull(items.vendorCheckedAt), lt(items.vendorCheckedAt, cutoff))).limit(1);
  if (!due.length) return null;
  const { forever, classic } = await source.load();
  const all = await db.select({ id: items.id, name: items.name }).from(items);
  // Items with the same price and source are written together.
  const groups = new Map<string, { sell: number; source: VendorSellSource | null; ids: number[] }>();
  const result: VendorPriceSyncResult = { forever: 0, classic: 0, unknown: 0 };
  for (const { id, name } of all) {
    const own = forever.get(id);
    const old = classic.get(id);
    const from: VendorSellSource | null = own ? "forever" : old && old.name === name ? "classic" : null;
    const sell = from === "forever" ? own!.sell : from === "classic" ? old!.sell : 0;
    result[from ?? "unknown"]++;
    const key = `${from}:${sell}`;
    const g = groups.get(key);
    if (g) g.ids.push(id);
    else groups.set(key, { sell, source: from, ids: [id] });
  }
  await db.transaction(async (tx) => {
    for (const g of groups.values())
      for (let i = 0; i < g.ids.length; i += 500)
        await tx.update(items).set({ vendorSellCopper: g.sell, vendorSellSource: g.source, vendorCheckedAt: now }).where(inArray(items.id, g.ids.slice(i, i + 500)));
  });
  return result;
}
