import { localDayKey } from "@fgl/core";
import { median } from "./stats";
import type { PricePoint } from "./types";

/**
 * The Forever Commodity Index (FCI): an S&P 500-style index for the auction
 * house, built from a fixed basket of everyday trade goods. It answers "are
 * things getting more expensive?" (inflation) and its mirror, "what is a gold
 * coin worth?" (buying power). A health score sums up the economy from price
 * stability, trading activity and supply.
 *
 * How it is built:
 * - Each item's price for a day is the median of that day's hourly lowest
 *   buyouts, so one odd listing does not move it.
 * - Each item has one weight for the whole window: its share of the gold
 *   traded (estimated sales), or, without sales data, of the gold listed
 *   ("market cap": price × units on the auction house). No item may weigh
 *   more than WEIGHT_CAP, so one pricey herb cannot run the index.
 * - The index is chained: each day moves by the weighted average log change
 *   of the items priced on both days. An item that is missing for a day just
 *   sits out, instead of jerking the index.
 * - 100 = the first day of the window.
 */

export type EconomySector = "metals" | "cloth" | "herbs" | "leather" | "enchanting" | "potions";

export interface BasketItem {
  id: number;
  name: string;
  sector: EconomySector;
}

export const SECTOR_LABELS: Record<EconomySector, { name: string; emoji: string }> = {
  metals: { name: "Ore & metal", emoji: "⛏️" },
  cloth: { name: "Cloth", emoji: "🧵" },
  herbs: { name: "Herbs", emoji: "🌿" },
  leather: { name: "Leather", emoji: "🐾" },
  enchanting: { name: "Enchanting", emoji: "✨" },
  potions: { name: "Potions", emoji: "🧪" },
};

export const SECTOR_ORDER: EconomySector[] = ["metals", "cloth", "herbs", "leather", "enchanting", "potions"];

const b = (sector: EconomySector, list: [number, string][]): BasketItem[] => list.map(([id, name]) => ({ id, name, sector }));

/**
 * The basket: raw materials every level range buys and sells, so the index
 * follows the whole economy rather than one profession. Items that never show
 * up on our auction house simply sit out. Names are fallbacks; the catalog's
 * names win.
 */
export const FCI_BASKET: BasketItem[] = [
  ...b("metals", [
    [2770, "Copper Ore"], [2771, "Tin Ore"], [2772, "Iron Ore"], [3858, "Mithril Ore"], [10620, "Thorium Ore"],
    [2840, "Copper Bar"], [2841, "Bronze Bar"], [3575, "Iron Bar"], [3860, "Mithril Bar"], [12359, "Thorium Bar"],
    [2836, "Coarse Stone"], [2838, "Heavy Stone"], [7912, "Solid Stone"], [12365, "Dense Stone"],
  ]),
  ...b("cloth", [[2589, "Linen Cloth"], [2592, "Wool Cloth"], [4306, "Silk Cloth"], [4338, "Mageweave Cloth"], [14047, "Runecloth"]]),
  ...b("herbs", [
    [2447, "Peacebloom"], [765, "Silverleaf"], [2449, "Earthroot"], [785, "Mageroyal"], [2450, "Briarthorn"], [2453, "Bruiseweed"],
    [3820, "Stranglekelp"], [2452, "Swiftthistle"], [3356, "Kingsblood"], [3357, "Liferoot"], [3818, "Fadeleaf"], [3821, "Goldthorn"],
    [3358, "Khadgar's Whisker"], [4625, "Firebloom"], [8831, "Purple Lotus"], [8836, "Arthas' Tears"], [8838, "Sungrass"],
    [8846, "Gromsblood"], [13464, "Golden Sansam"], [13463, "Dreamfoil"], [13465, "Mountain Silversage"], [13466, "Plaguebloom"],
    [13467, "Icecap"], [13468, "Black Lotus"],
  ]),
  ...b("leather", [[2318, "Light Leather"], [2319, "Medium Leather"], [4234, "Heavy Leather"], [4304, "Thick Leather"], [8170, "Rugged Leather"]]),
  ...b("enchanting", [
    [10940, "Strange Dust"], [11083, "Soul Dust"], [11137, "Vision Dust"], [11176, "Dream Dust"], [16204, "Illusion Dust"],
    [10938, "Lesser Magic Essence"], [16203, "Greater Eternal Essence"], [14344, "Large Brilliant Shard"],
  ]),
  ...b("potions", [
    [929, "Healing Potion"], [1710, "Greater Healing Potion"], [3928, "Superior Healing Potion"], [13446, "Major Healing Potion"],
    [3827, "Mana Potion"], [6149, "Greater Mana Potion"], [13444, "Major Mana Potion"], [13452, "Elixir of the Mongoose"],
  ]),
];

/** Largest weight one item may have in the index. */
export const WEIGHT_CAP = 0.08;
/** Items that need a price on a day before the index counts that day. */
export const MIN_ITEMS_PER_DAY = 5;
/** Hourly prices an item needs in a day for that day's median to count. */
const MIN_POINTS_PER_ITEM_DAY = 3;
/** Days of sales data before weights come from gold traded rather than gold listed. */
const MIN_SALES_DAYS = 3;

export interface ItemSalesDay {
  /** Local day key (YYYY-MM-DD). */
  day: string;
  soldCopper: number;
  soldQuantity: number;
  /** Minutes of snapshot-to-snapshot comparison that fell in this day. */
  minutes: number;
}

export interface EconomyInput {
  basket: readonly BasketItem[];
  /** Hourly price points per item id. */
  history: ReadonlyMap<number, readonly PricePoint[]>;
  /** Estimated sales per item (optional; without it weights come from gold listed). */
  sales?: ReadonlyMap<number, readonly { observedAt: Date; intervalMinutes: number; soldQuantity: number; soldCopper: number }[]>;
  timeZone: string;
}

export interface EconomyDay {
  day: string;
  /** Index level (100 = first day). */
  index: number;
  /** Change from the day before, in basis points. */
  changeBps: number;
  /** Basket items priced that day. */
  items: number;
  /** Gold traded in basket items that day (copper), null without sales data that day. */
  tradedCopper: number | null;
  /** Units of basket items listed (sum of each item's daily median), weighted items only. */
  supplyUnits: number;
  /** Health score 0-100 for this day (null on the first days, before there is anything to compare). */
  health: number | null;
}

export interface SectorIndex {
  sector: EconomySector;
  items: number;
  weight: number;
  /** Latest level (100 = first day). */
  index: number;
  change7dBps: number | null;
}

export interface IndexDriver {
  id: number;
  name: string;
  sector: EconomySector;
  weight: number;
  /** Item's own price change over the last 7 days (or the window), basis points. */
  changeBps: number;
  /** Its push on the index over that time, in basis points of the index. */
  contributionBps: number;
}

export type HealthBand = "booming" | "healthy" | "mixed" | "weak" | "stressed";

export interface HealthPart {
  key: "stability" | "calm" | "activity" | "supply";
  label: string;
  score: number;
  /** Plain-words reading, e.g. "prices up 3% this week". */
  note: string;
}

export interface EconomyHealth {
  score: number;
  band: HealthBand;
  parts: HealthPart[];
}

export interface EconomyReport {
  days: EconomyDay[];
  /** First and last day keys of the series. */
  baseDay: string | null;
  lastDay: string | null;
  /** Latest level, 100 = base day. */
  index: number | null;
  change1dBps: number | null;
  change7dBps: number | null;
  /** Days the "week" change actually spans (up to 7, fewer while history is short). */
  weekDays: number;
  changeAllBps: number | null;
  /**
   * Gold buying power against the base day, in basis points of what it was:
   * 9_346 = a gold coin buys 93.5% of what it bought then.
   */
  buyingPowerBps: number | null;
  /** The last 7 days' price change kept up for 30 days: inflation's monthly pace (needs 3+ days). */
  monthlyPaceBps: number | null;
  sectors: SectorIndex[];
  drivers: IndexDriver[];
  health: EconomyHealth | null;
  /** How the weights were set. */
  weighting: "traded" | "listed" | "none";
  /** Basket items with any price in the window. */
  coveredItems: number;
  basketSize: number;
  /** What is still missing, in plain words (empty when the report is complete). */
  needs: string;
}

/** localDayKey memoised per minute: every item shares the same hourly snapshot times. */
function dayKeyer(timeZone: string): (d: Date) => string {
  const memo = new Map<number, string>();
  return (d) => {
    const m = Math.floor(d.getTime() / 60_000);
    let k = memo.get(m);
    if (k === undefined) {
      k = localDayKey(d, timeZone);
      memo.set(m, k);
    }
    return k;
  };
}

const bps = (ratio: number) => Math.round((ratio - 1) * 10_000);
const clamp = (v: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));

/** Per item: day key → daily median price and median units listed. */
function dailyPrices(points: readonly PricePoint[], dayKey: (d: Date) => string): Map<string, { price: number; qty: number }> {
  const byDay = new Map<string, { prices: number[]; qty: number[] }>();
  for (const p of points) {
    if (!(p.minUnitPrice > 0)) continue;
    const k = dayKey(p.observedAt);
    const d = byDay.get(k) ?? { prices: [], qty: [] };
    d.prices.push(p.minUnitPrice);
    d.qty.push(p.totalQuantity);
    byDay.set(k, d);
  }
  const out = new Map<string, { price: number; qty: number }>();
  for (const [k, d] of byDay) {
    if (d.prices.length < MIN_POINTS_PER_ITEM_DAY) continue;
    out.set(k, { price: median(d.prices)!, qty: median(d.qty)! });
  }
  return out;
}

function salesByDay(
  points: readonly { observedAt: Date; intervalMinutes: number; soldQuantity: number; soldCopper: number }[],
  dayKey: (d: Date) => string,
): Map<string, ItemSalesDay> {
  const out = new Map<string, ItemSalesDay>();
  for (const p of points) {
    if (!(p.intervalMinutes > 0)) continue;
    const day = dayKey(p.observedAt);
    const d = out.get(day) ?? { day, soldCopper: 0, soldQuantity: 0, minutes: 0 };
    d.soldCopper += p.soldCopper;
    d.soldQuantity += p.soldQuantity;
    d.minutes += p.intervalMinutes;
    out.set(day, d);
  }
  return out;
}

/**
 * Cap weights at `cap` and hand the excess to the uncapped items, in
 * proportion, until nothing is over (the way capped indexes do it).
 */
export function capWeights(raw: ReadonlyMap<number, number>, cap = WEIGHT_CAP): Map<number, number> {
  const total = [...raw.values()].reduce((a, v) => a + v, 0);
  const w = new Map<number, number>();
  if (!(total > 0)) return w;
  for (const [id, v] of raw) w.set(id, v / total);
  // With fewer than 1/cap items, a cap cannot hold: equal weights is the best it can do.
  if (w.size * cap < 1) {
    for (const id of w.keys()) w.set(id, 1 / w.size);
    return w;
  }
  const capped = new Set<number>();
  for (let guard = 0; guard < 50; guard++) {
    let excess = 0;
    for (const [id, v] of w) {
      if (v > cap + 1e-12) {
        excess += v - cap;
        w.set(id, cap);
        capped.add(id);
      }
    }
    if (excess <= 1e-12) break;
    const free = [...w.entries()].filter(([id]) => !capped.has(id));
    const freeTotal = free.reduce((a, [, v]) => a + v, 0);
    if (!(freeTotal > 0)) break;
    for (const [id, v] of free) w.set(id, v + (excess * v) / freeTotal);
  }
  return w;
}

/** Chained index over `days` for items with weights; returns level per day and items priced. */
function chain(
  days: readonly string[],
  weights: ReadonlyMap<number, number>,
  prices: ReadonlyMap<number, Map<string, { price: number; qty: number }>>,
): { level: number[]; items: number[] } {
  const level: number[] = [];
  const items: number[] = [];
  let lvl = 100;
  for (let i = 0; i < days.length; i++) {
    const today = days[i]!;
    let n = 0;
    for (const id of weights.keys()) if (prices.get(id)?.has(today)) n++;
    items.push(n);
    if (i > 0) {
      const prev = days[i - 1]!;
      let sw = 0;
      let s = 0;
      for (const [id, w] of weights) {
        const p = prices.get(id);
        const a = p?.get(prev)?.price;
        const c = p?.get(today)?.price;
        if (!a || !c) continue;
        sw += w;
        s += w * Math.log(c / a);
      }
      if (sw > 0) lvl *= Math.exp(s / sw);
    }
    level.push(lvl);
  }
  return { level, items };
}

/** Every local day key from first to last, with no gaps. */
function dayRange(keys: readonly string[]): string[] {
  if (!keys.length) return [];
  const sorted = [...keys].sort();
  const out: string[] = [];
  const end = sorted[sorted.length - 1]!;
  let d = new Date(`${sorted[0]}T12:00:00Z`);
  for (let guard = 0; guard < 400; guard++) {
    const k = d.toISOString().slice(0, 10);
    out.push(k);
    if (k >= end) break;
    d = new Date(d.getTime() + 86_400_000);
  }
  return out;
}

export function healthBand(score: number): HealthBand {
  if (score >= 80) return "booming";
  if (score >= 60) return "healthy";
  if (score >= 40) return "mixed";
  if (score >= 20) return "weak";
  return "stressed";
}

export const HEALTH_LABELS: Record<HealthBand, { name: string; emoji: string }> = {
  booming: { name: "Booming", emoji: "🟢" },
  healthy: { name: "Healthy", emoji: "🟢" },
  mixed: { name: "Mixed", emoji: "🟡" },
  weak: { name: "Weak", emoji: "🟠" },
  stressed: { name: "Stressed", emoji: "🔴" },
};

const pctWords = (b: number) => `${Math.abs(b / 100).toFixed(Math.abs(b) < 1000 ? 1 : 0)}%`;

/**
 * Health on day i: price stability (7-day move: 0% → 100, 15% either way → 0),
 * calm (typical daily move: 0% → 100, 5% → 0), activity (gold traded that day
 * against the window's typical day: same → 70, +43% or more → 100) and supply
 * (units listed against the window's typical: same → 75, a third more → 100).
 * Parts without data sit out and the rest are re-weighted.
 */
function healthAt(i: number, days: readonly EconomyDay[], typicalTraded: number | null, typicalSupply: number | null): EconomyHealth | null {
  if (i < 1) return null;
  const parts: (HealthPart & { weight: number })[] = [];
  const from = Math.max(0, i - 7);
  const move = days[i]!.index / days[from]!.index;
  const moveBps = bps(move);
  parts.push({
    key: "stability",
    label: "Price stability",
    score: Math.round(clamp(100 - (Math.abs(moveBps) / 1500) * 100)),
    note: `prices ${Math.abs(moveBps) < 50 ? "flat" : `${moveBps > 0 ? "up" : "down"} ${pctWords(moveBps)}`} ${i - from === 1 ? "since yesterday" : `in ${i - from} days`}`,
    weight: 35,
  });
  const swings = days.slice(from + 1, i + 1).map((d) => Math.abs(d.changeBps));
  const swing = median(swings) ?? 0;
  parts.push({
    key: "calm",
    label: "Calm",
    score: Math.round(clamp(100 - (swing / 500) * 100)),
    note: `typical day moves ${pctWords(swing)}`,
    weight: 15,
  });
  const traded = days[i]!.tradedCopper;
  if (traded !== null && typicalTraded && typicalTraded > 0) {
    const r = traded / typicalTraded;
    parts.push({
      key: "activity",
      label: "Trading activity",
      score: Math.round(clamp(r * 70)),
      note: Math.abs(r - 1) < 0.05 ? "a normal day of trading" : `${pctWords(bps(r))} ${r > 1 ? "more" : "less"} gold traded than usual`,
      weight: 25,
    });
  }
  const supply = days[i]!.supplyUnits;
  if (typicalSupply && typicalSupply > 0 && supply > 0) {
    const r = supply / typicalSupply;
    parts.push({
      key: "supply",
      label: "Supply",
      score: Math.round(clamp(r * 75)),
      note: Math.abs(r - 1) < 0.05 ? "normal amount listed" : `${pctWords(bps(r))} ${r > 1 ? "more" : "fewer"} goods listed than usual`,
      weight: 25,
    });
  }
  const tw = parts.reduce((a, p) => a + p.weight, 0);
  const score = Math.round(parts.reduce((a, p) => a + p.score * p.weight, 0) / tw);
  // Calm prices alone are not a boom: "booming" needs busy trading.
  const activity = parts.find((p) => p.key === "activity");
  const band = healthBand(score) === "booming" && (!activity || activity.score < 70) ? "healthy" : healthBand(score);
  return { score, band, parts: parts.map(({ weight: _w, ...p }) => p) };
}

/** Build the index, sector indexes, drivers and health from hourly prices (and sales, when known). */
export function economyReport(input: EconomyInput): EconomyReport {
  const { basket, timeZone } = input;
  const dayKey = dayKeyer(timeZone);
  const prices = new Map<number, Map<string, { price: number; qty: number }>>();
  for (const item of basket) {
    const pts = input.history.get(item.id);
    if (!pts?.length) continue;
    const d = dailyPrices(pts, dayKey);
    if (d.size) prices.set(item.id, d);
  }
  const sales = new Map<number, Map<string, ItemSalesDay>>();
  for (const item of basket) {
    const pts = input.sales?.get(item.id);
    if (pts?.length) sales.set(item.id, salesByDay(pts, dayKey));
  }

  const allDays = dayRange([...prices.values()].flatMap((m) => [...m.keys()]));
  // Minutes of sales comparison per day (every item has a row per compared snapshot, zero or not).
  const salesMinutes = new Map<string, number>();
  for (const m of sales.values()) for (const d of m.values()) salesMinutes.set(d.day, Math.max(salesMinutes.get(d.day) ?? 0, d.minutes));
  const salesDays = [...salesMinutes.values()].filter((m) => m >= 12 * 60).length;

  // Weights: gold traded per day if there are enough sales days, else gold listed.
  const raw = new Map<number, number>();
  let weighting: EconomyReport["weighting"] = "none";
  if (salesDays >= MIN_SALES_DAYS) {
    for (const [id, m] of sales) {
      if (!prices.has(id)) continue;
      const copper = [...m.values()].reduce((a, d) => a + d.soldCopper, 0);
      const minutes = [...m.values()].reduce((a, d) => a + d.minutes, 0);
      if (copper > 0 && minutes > 0) raw.set(id, (copper / minutes) * 1440);
    }
    if (raw.size >= MIN_ITEMS_PER_DAY) weighting = "traded";
    else raw.clear();
  }
  if (weighting === "none") {
    for (const [id, m] of prices) {
      const vals = [...m.values()].map((d) => d.price * d.qty);
      const v = median(vals);
      if (v && v > 0) raw.set(id, v);
    }
    if (raw.size) weighting = "listed";
  }
  const weights = capWeights(raw);

  // Only days with enough items priced count; trim the window to start at the first such day.
  const counted = (() => {
    const n = allDays.map((d) => [...weights.keys()].filter((id) => prices.get(id)?.has(d)).length);
    const first = n.findIndex((x) => x >= MIN_ITEMS_PER_DAY);
    if (first < 0) return [] as string[];
    return allDays.slice(first).filter((_, i) => n[first + i]! >= MIN_ITEMS_PER_DAY);
  })();

  const { level, items } = chain(counted, weights, prices);
  const days: EconomyDay[] = counted.map((day, i) => {
    let traded: number | null = null;
    if ((salesMinutes.get(day) ?? 0) >= 12 * 60) {
      traded = 0;
      for (const id of weights.keys()) {
        const s = sales.get(id)?.get(day);
        // Scale a partly covered day up to a full day.
        if (s && s.minutes > 0) traded += (s.soldCopper / s.minutes) * 1440;
      }
      traded = Math.round(traded);
    }
    let supply = 0;
    for (const id of weights.keys()) supply += prices.get(id)?.get(day)?.qty ?? 0;
    return {
      day,
      index: level[i]!,
      changeBps: i === 0 ? 0 : bps(level[i]! / level[i - 1]!),
      items: items[i]!,
      tradedCopper: traded,
      supplyUnits: supply,
      health: null,
    };
  });

  // Supply comparisons use items priced that day only, so a missing item does not look like a shortage.
  const typicalTraded = median(days.map((d) => d.tradedCopper).filter((v): v is number => v !== null && v > 0));
  const supplyPerItem = days.map((d) => (d.items ? d.supplyUnits / d.items : 0));
  const typicalPerItem = median(supplyPerItem.filter((v) => v > 0));
  const healths = days.map((_, i) =>
    healthAt(
      i,
      days.map((d, j) => ({ ...d, supplyUnits: supplyPerItem[j]! })),
      typicalTraded,
      typicalPerItem,
    ),
  );
  days.forEach((d, i) => (d.health = healths[i]?.score ?? null));

  const last = days.length - 1;
  const at = (back: number) => (last - back >= 0 ? days[last - back]! : null);
  const changeOver = (back: number) => {
    const a = at(back);
    return a && last >= back && back > 0 ? bps(days[last]!.index / a.index) : null;
  };
  const index = last >= 0 ? days[last]!.index : null;
  const back7 = Math.min(7, last);
  const change7dBps = back7 >= 1 ? changeOver(back7) : null;

  // Sectors.
  const sectors: SectorIndex[] = [];
  for (const sector of SECTOR_ORDER) {
    const sw = new Map([...weights].filter(([id]) => basket.find((x) => x.id === id)?.sector === sector));
    if (!sw.size || !counted.length) continue;
    const total = [...sw.values()].reduce((a, v) => a + v, 0);
    const lv = chain(counted, sw, prices).level;
    sectors.push({
      sector,
      items: sw.size,
      weight: total,
      index: lv[lv.length - 1]!,
      change7dBps: back7 >= 1 ? bps(lv[last]! / lv[last - back7]!) : null,
    });
  }

  // Drivers: item price change from the comparison day (or nearest earlier priced day) to today.
  const drivers: IndexDriver[] = [];
  if (back7 >= 1) {
    const fromDay = counted[last - back7]!;
    const toDay = counted[last]!;
    const wsum = [...weights.values()].reduce((a, v) => a + v, 0);
    for (const [id, w] of weights) {
      const p = prices.get(id);
      const a = p?.get(fromDay)?.price;
      const c = p?.get(toDay)?.price;
      if (!a || !c) continue;
      const item = basket.find((x) => x.id === id)!;
      const ch = bps(c / a);
      drivers.push({ id, name: item.name, sector: item.sector, weight: w / wsum, changeBps: ch, contributionBps: Math.round((w / wsum) * Math.log(c / a) * 10_000) });
    }
    drivers.sort((x, y) => Math.abs(y.contributionBps) - Math.abs(x.contributionBps));
  }

  const needs: string[] = [];
  if (!days.length) needs.push(`a day of hourly prices for at least ${MIN_ITEMS_PER_DAY} basket items`);
  else if (days.length < 8) needs.push(`${8 - days.length} more day${8 - days.length === 1 ? "" : "s"} for a full week of index history`);
  if (weighting === "listed") needs.push(`${MIN_SALES_DAYS} days of sales estimates to weight items by gold traded (using gold listed for now)`);

  return {
    days,
    baseDay: days[0]?.day ?? null,
    lastDay: days[last]?.day ?? null,
    index,
    change1dBps: last >= 1 ? changeOver(1) : null,
    change7dBps,
    weekDays: Math.max(0, back7),
    changeAllBps: last >= 1 ? bps(days[last]!.index / 100) : null,
    buyingPowerBps: index ? Math.round((100 / index) * 10_000) : null,
    monthlyPaceBps: change7dBps !== null && back7 >= 3 ? bps(Math.pow(1 + change7dBps / 10_000, 30 / back7)) : null,
    sectors,
    drivers,
    health: last >= 0 ? healths[last] ?? null : null,
    weighting,
    coveredItems: prices.size,
    basketSize: basket.length,
    needs: needs.join("; "),
  };
}
