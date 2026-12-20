/**
 * Sales estimates from auction snapshots.
 *
 * Blizzard does not report sales. Comparing two hourly snapshots does: a listing
 * that vanished before its timer could have run out was most likely bought (or
 * cancelled, which looks the same), and a stack that shrank was partly bought.
 * Everything here is an estimate and is labelled that way wherever it is shown.
 */

/** The fields of a listing the comparison needs. */
export interface SalesListing {
  auctionId: string;
  itemId: number;
  /** Buyout per unit; null for bid-only listings (never counted). */
  unitPrice: number | null;
  quantity: number;
  /** Blizzard's time-left bucket: SHORT, MEDIUM, LONG, VERY_LONG. */
  timeLeft?: string | null;
}

export interface ItemSales {
  itemId: number;
  soldQuantity: number;
  soldListings: number;
  soldCopper: number;
  expiredQuantity: number;
  pulledQuantity: number;
}

/**
 * The least time (minutes) a listing in each bucket had left. If the gap
 * between snapshots is longer, the listing may simply have expired.
 * SHORT < 30 min, MEDIUM 30 min to 2 h, LONG 2 to 12 h, VERY_LONG 12 to 48 h.
 */
export const TIME_LEFT_MIN_MINUTES: Record<string, number> = { SHORT: 0, MEDIUM: 30, LONG: 120, VERY_LONG: 720 };

/** Snapshots further apart than this are not compared: too much happens in between. */
export const MAX_SALES_GAP_MINUTES = 180;
/** If fewer of the older snapshot's listings survive, auction ids are not stable (or data broke): skip. */
export const MIN_SURVIVING_SHARE = 0.2;

export type SalesComparison = { ok: true; items: Map<number, ItemSales> } | { ok: false; reason: string };

/** Could a listing with this time-left bucket have expired within `gapMinutes`? Unknown buckets: assume yes. */
export function couldHaveExpired(timeLeft: string | null | undefined, gapMinutes: number): boolean {
  const least = timeLeft ? TIME_LEFT_MIN_MINUTES[timeLeft] : undefined;
  return least === undefined || least < gapMinutes;
}

/**
 * Compare two snapshots of the same house and estimate what sold in between.
 * - Same auction id, smaller quantity: the difference was bought.
 * - Gone, and too much time left to have expired: bought (or cancelled).
 * - Gone, and it could have expired: counted as expired, not sold.
 * - Commodities are always bought cheapest first, so a gone commodity listing
 *   priced above one that stayed up was pulled by its seller, not bought.
 */
export function estimateSales(
  prev: readonly SalesListing[],
  curr: readonly SalesListing[],
  gapMinutes: number,
  isCommodity: (itemId: number) => boolean = () => false,
): SalesComparison {
  if (!(gapMinutes > 0)) return { ok: false, reason: "snapshots are not in order" };
  if (gapMinutes > MAX_SALES_GAP_MINUTES) return { ok: false, reason: `snapshots are ${Math.round(gapMinutes)} minutes apart` };
  const priced = prev.filter((l) => l.unitPrice !== null && l.quantity > 0);
  if (!priced.length) return { ok: false, reason: "no earlier listings" };
  const now = new Map(curr.map((l) => [l.auctionId, l]));
  const survived = priced.filter((l) => now.has(l.auctionId)).length;
  if (survived < priced.length * MIN_SURVIVING_SHARE) return { ok: false, reason: `only ${survived} of ${priced.length} listings carried over` };

  // Cheapest listing per commodity that stayed up the whole time.
  const cheapestStayed = new Map<number, number>();
  for (const l of priced) {
    if (!now.has(l.auctionId)) continue;
    const c = cheapestStayed.get(l.itemId);
    if (c === undefined || l.unitPrice! < c) cheapestStayed.set(l.itemId, l.unitPrice!);
  }

  const out = new Map<number, ItemSales>();
  const row = (itemId: number) => {
    let r = out.get(itemId);
    if (!r) out.set(itemId, (r = { itemId, soldQuantity: 0, soldListings: 0, soldCopper: 0, expiredQuantity: 0, pulledQuantity: 0 }));
    return r;
  };
  for (const l of priced) {
    const after = now.get(l.auctionId);
    const price = l.unitPrice!;
    if (after) {
      const bought = l.quantity - after.quantity;
      if (bought > 0 && after.itemId === l.itemId) {
        const r = row(l.itemId);
        r.soldQuantity += bought;
        r.soldListings += 1;
        r.soldCopper += bought * price;
      }
      continue;
    }
    const r = row(l.itemId);
    if (couldHaveExpired(l.timeLeft, gapMinutes)) r.expiredQuantity += l.quantity;
    else if (isCommodity(l.itemId) && price > (cheapestStayed.get(l.itemId) ?? Infinity)) r.pulledQuantity += l.quantity;
    else {
      r.soldQuantity += l.quantity;
      r.soldListings += 1;
      r.soldCopper += l.quantity * price;
    }
  }
  return { ok: true, items: out };
}

/** One compared snapshot: when it was taken, how many minutes it covers, and this item's sales in them. */
export interface SalesPoint {
  observedAt: Date;
  intervalMinutes: number;
  soldQuantity: number;
  soldCopper: number;
}

export interface SalesSummary {
  /** Average units sold per day over the window (null until enough hours are covered). */
  perDay: number | null;
  /** Units per day in the last 24 hours. */
  perDay24h: number | null;
  /** Last 24 h against the days before, in basis points (null without enough of both). */
  changeBps: number | null;
  /** Average price the estimated sales were listed at. */
  avgSalePrice: number | null;
  /** Units per day for each whole day, oldest first (null = no coverage that day). */
  daily: (number | null)[];
  /** Hours of comparisons behind `perDay`. */
  coveredHours: number;
  windowDays: number;
}

/** Hours of comparisons needed before a per-day rate is shown. */
export const MIN_SALES_HOURS = 6;

/** Sales per day from compared snapshots in the last `days` before `until`. */
export function summarizeSales(points: readonly SalesPoint[], until: Date, days = 7): SalesSummary {
  const end = until.getTime();
  const start = end - days * 86_400_000;
  const inWindow = points.filter((p) => p.observedAt.getTime() > start && p.observedAt.getTime() <= end && p.intervalMinutes > 0);
  const rate = (ps: readonly SalesPoint[], minHours: number) => {
    const minutes = ps.reduce((n, p) => n + p.intervalMinutes, 0);
    if (minutes < minHours * 60) return null;
    return (ps.reduce((n, p) => n + p.soldQuantity, 0) / minutes) * 1440;
  };
  const minutes = inWindow.reduce((n, p) => n + p.intervalMinutes, 0);
  const sold = inWindow.reduce((n, p) => n + p.soldQuantity, 0);
  const copper = inWindow.reduce((n, p) => n + p.soldCopper, 0);
  const dayStart = end - 86_400_000;
  const last = inWindow.filter((p) => p.observedAt.getTime() > dayStart);
  const before = inWindow.filter((p) => p.observedAt.getTime() <= dayStart);
  const perDay24h = rate(last, MIN_SALES_HOURS);
  const perDayBefore = rate(before, 24);
  const daily: (number | null)[] = [];
  for (let d = days - 1; d >= 0; d--) {
    const hi = end - d * 86_400_000;
    daily.push(rate(inWindow.filter((p) => p.observedAt.getTime() > hi - 86_400_000 && p.observedAt.getTime() <= hi), 1));
  }
  return {
    perDay: rate(inWindow, MIN_SALES_HOURS),
    perDay24h,
    changeBps: perDay24h !== null && perDayBefore !== null && perDayBefore > 0 ? Math.round(((perDay24h - perDayBefore) / perDayBefore) * 10_000) : null,
    avgSalePrice: sold > 0 ? Math.round(copper / sold) : null,
    daily,
    coveredHours: minutes / 60,
    windowDays: days,
  };
}

const BARS = "▁▂▃▄▅▆▇█";

/** A one-line bar chart of daily sales; days without data are a dot. */
export function salesBars(daily: readonly (number | null)[]): string {
  const vals = daily.filter((v): v is number => v !== null);
  const max = Math.max(0, ...vals);
  return daily.map((v) => (v === null ? "·" : max <= 0 ? BARS[0] : BARS[Math.min(BARS.length - 1, Math.round((v / max) * (BARS.length - 1)))])).join("");
}

export interface Liquidity {
  /** 0 to 100: how quickly what is listed now turns over at the current sales pace. */
  score: number;
  label: "Sells fast" | "Steady" | "Slow" | "Very slow";
  /** Days for everything listed now to sell at the current pace. */
  supplyDays: number | null;
  /** Days for your units to sell if you list cheapest (front of the line). */
  frontDays: number | null;
  /** Days if every unit listed now sells before yours (back of the line). */
  behindDays: number | null;
}

/**
 * Liquidity from estimated sales and current supply: "how long until my N sell".
 * Score halves at two days of supply; items selling under one a day are scaled down.
 */
export function liquidity(perDay: number | null, listed: number, quantity: number): Liquidity | null {
  if (perDay === null) return null;
  if (!(perDay > 0)) return { score: 0, label: "Very slow", supplyDays: null, frontDays: null, behindDays: null };
  const supplyDays = listed / perDay;
  const score = Math.round((100 / (1 + supplyDays / 2)) * Math.min(1, perDay));
  const label = score >= 70 ? "Sells fast" : score >= 40 ? "Steady" : score >= 15 ? "Slow" : "Very slow";
  return { score, label, supplyDays, frontDays: quantity / perDay, behindDays: (listed + quantity) / perDay };
}
