import { median, quantile } from "./stats";
import type { PricePoint } from "./types";

/**
 * Stock-style signals from an item's stored hourly lowest buyouts:
 * - volatility: how much the typical price moves from one day to the next;
 * - moving averages: the typical price over the last 24 hours and the last 7 days,
 *   and which way it is heading;
 * - support and resistance: the price the item usually bottoms out at each day
 *   (its floor) and tops out at (its ceiling);
 * - a signal: buy when the price dips under its floor and is not in a slide,
 *   sell (list) when it is over its ceiling.
 *
 * Auction prices have stray listings (a 1c undercut, a 999g typo), so every
 * figure here is a median or percentile rather than a plain mean or min/max.
 */

export type VolatilityLevel = "steady" | "moderate" | "swingy" | "wild" | "unknown";
export type TrendDirection = "up" | "flat" | "down" | "unknown";
export type PriceSignalKind = "buy-dip" | "falling" | "sell-high" | "in-range" | "unknown";

export interface Volatility {
  level: VolatilityLevel;
  /** Median day-to-day change of the daily typical price, in basis points (600 = 6%). */
  dailySwingBps: number | null;
  /** Number of day-to-day changes the figure is based on. */
  changes: number;
}

export interface MovingAverages {
  /** Median of the hourly lowest buyouts over the last 24 hours. */
  ma24h: number | null;
  /** Median of the hourly lowest buyouts over the last 7 days. */
  ma7d: number | null;
  /** (ma24h − ma7d) / ma7d, in basis points. */
  gapBps: number | null;
  direction: TrendDirection;
}

export interface SupportResistance {
  /** Usual floor: the median of each earlier day's low (10th percentile of its hours). */
  support: number | null;
  /** Usual ceiling: the median of each earlier day's high (90th percentile of its hours). */
  resistance: number | null;
  /** Full days the levels are based on (the newest 24 hours are left out). */
  days: number;
}

export interface PriceSignals {
  volatility: Volatility;
  averages: MovingAverages;
  levels: SupportResistance;
  current: number | null;
  signal: PriceSignalKind;
  /** How far the current price is under the floor (buy) or over the ceiling (sell), in basis points. */
  breakBps: number | null;
  /** Plain-language explanation of the signal. */
  reason: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A 24-hour bucket counts as a day only with this many hourly prices. */
export const SIGNAL_MIN_HOURS_PER_DAY = 12;
/** Earlier full days needed before a floor and ceiling are given. */
export const SIGNAL_MIN_DAYS = 3;

/** Volatility bands by typical daily swing (basis points). */
const VOL_BANDS: [number, VolatilityLevel][] = [
  [300, "steady"],
  [800, "moderate"],
  [1500, "swingy"],
];

function volatilityLevel(bps: number): VolatilityLevel {
  for (const [max, level] of VOL_BANDS) if (bps < max) return level;
  return "wild";
}

/** Prices in 24-hour buckets counted back from `end`, oldest first; null for thin buckets. */
function dailyBuckets(points: readonly PricePoint[], end: number, days: number): (number[] | null)[] {
  const out: (number[] | null)[] = [];
  for (let d = days - 1; d >= 0; d--) {
    const hi = end - d * DAY_MS;
    const lo = hi - DAY_MS;
    const prices = points.filter((p) => p.observedAt.getTime() > lo && p.observedAt.getTime() <= hi).map((p) => p.minUnitPrice);
    out.push(prices.length >= SIGNAL_MIN_HOURS_PER_DAY ? prices : null);
  }
  return out;
}

function within(points: readonly PricePoint[], end: number, ms: number): number[] {
  return points.filter((p) => p.observedAt.getTime() > end - ms).map((p) => p.minUnitPrice);
}

const bps = (a: number, b: number) => Math.round(((a - b) / b) * 10_000);

/** Day-to-day swing of the daily typical (median) price. */
export function volatility(points: readonly PricePoint[], opts: { days?: number } = {}): Volatility {
  const pts = clean(points);
  const last = pts[pts.length - 1];
  if (!last) return { level: "unknown", dailySwingBps: null, changes: 0 };
  const days = opts.days ?? Math.max(1, Math.ceil((last.observedAt.getTime() - pts[0]!.observedAt.getTime()) / DAY_MS) + 1);
  const medians = dailyBuckets(pts, last.observedAt.getTime(), days).map((b) => (b ? median(b) : null));
  const changes: number[] = [];
  for (let i = 1; i < medians.length; i++) {
    const a = medians[i - 1];
    const b = medians[i];
    if (a && b != null) changes.push(Math.abs(bps(b, a)));
  }
  const swing = changes.length >= 2 ? median(changes) : null;
  return { level: swing === null ? "unknown" : volatilityLevel(swing), dailySwingBps: swing, changes: changes.length };
}

/** 24-hour and 7-day typical prices and the direction between them. */
export function movingAverages(points: readonly PricePoint[], swingBps: number | null = null): MovingAverages {
  const pts = clean(points);
  const last = pts[pts.length - 1];
  if (!last) return { ma24h: null, ma7d: null, gapBps: null, direction: "unknown" };
  const end = last.observedAt.getTime();
  const span = end - pts[0]!.observedAt.getTime();
  const ma24h = median(within(pts, end, DAY_MS));
  // A 7-day average over less than two days says nothing a 24-hour one doesn't.
  const ma7d = span >= 2 * DAY_MS ? median(within(pts, end, 7 * DAY_MS)) : null;
  const gapBps = ma24h !== null && ma7d ? bps(ma24h, ma7d) : null;
  // A move counts as a trend only when it beats both 3% and half the usual daily swing.
  const threshold = Math.max(300, Math.round((swingBps ?? 0) / 2));
  const direction: TrendDirection = gapBps === null ? "unknown" : gapBps >= threshold ? "up" : gapBps <= -threshold ? "down" : "flat";
  return { ma24h, ma7d, gapBps, direction };
}

/** Usual daily floor and ceiling from the days before the newest 24 hours. */
export function supportResistance(points: readonly PricePoint[], opts: { days?: number } = {}): SupportResistance {
  const pts = clean(points);
  const last = pts[pts.length - 1];
  if (!last) return { support: null, resistance: null, days: 0 };
  const days = opts.days ?? Math.max(1, Math.ceil((last.observedAt.getTime() - pts[0]!.observedAt.getTime()) / DAY_MS) + 1);
  const earlier = dailyBuckets(pts, last.observedAt.getTime() - DAY_MS, Math.max(0, days - 1)).filter((b): b is number[] => b !== null);
  if (earlier.length < SIGNAL_MIN_DAYS) return { support: null, resistance: null, days: earlier.length };
  return {
    support: median(earlier.map((b) => quantile(b, 0.1)!)),
    resistance: median(earlier.map((b) => quantile(b, 0.9)!)),
    days: earlier.length,
  };
}

function clean(points: readonly PricePoint[]): PricePoint[] {
  return points.filter((p) => p.minUnitPrice > 0).sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
}

/** A slide this deep (24h typical under the 7-day typical) makes a dip a falling price, not a bargain. */
const FALLING_BPS = 1000;

/**
 * Volatility, moving averages, floor and ceiling, and a buy/sell signal for the
 * current lowest buyout (defaults to the newest stored price).
 */
export function priceSignals(history: readonly PricePoint[], current: number | null, opts: { days?: number } = {}): PriceSignals {
  const pts = clean(history);
  const vol = volatility(pts, opts);
  const averages = movingAverages(pts, vol.dailySwingBps);
  const levels = supportResistance(pts, opts);
  const now = current ?? pts[pts.length - 1]?.minUnitPrice ?? null;

  let signal: PriceSignalKind = "unknown";
  let breakBps: number | null = null;
  let reason: string;
  if (now === null) reason = "Nothing is listed right now.";
  else if (levels.support === null || levels.resistance === null) {
    reason = `Needs ${SIGNAL_MIN_DAYS + 1} days of hourly prices to find its usual floor and ceiling (has ${levels.days} full day${levels.days === 1 ? "" : "s"} before today).`;
  } else if (now < levels.support) {
    breakBps = bps(levels.support, now);
    const slide = averages.gapBps !== null && averages.gapBps <= -Math.max(FALLING_BPS, vol.dailySwingBps ?? 0);
    if (slide) {
      signal = "falling";
      reason = `Under its usual floor, but the last day is ${Math.abs(Math.round(averages.gapBps! / 100))}% below its week. Wait for it to level off.`;
    } else {
      signal = "buy-dip";
      reason = `${pctText(breakBps)} under its usual floor and not in a slide.`;
    }
  } else if (now > levels.resistance) {
    breakBps = bps(now, levels.resistance);
    signal = "sell-high";
    reason = `${pctText(breakBps)} over its usual ceiling. A good time to sell, a poor time to buy.`;
  } else {
    signal = "in-range";
    reason = "Between its usual floor and ceiling.";
  }
  return { volatility: vol, averages, levels, current: now, signal, breakBps, reason };
}

function pctText(b: number): string {
  const p = b / 100;
  return p < 1 ? "Just" : `${Math.round(p)}%`;
}
