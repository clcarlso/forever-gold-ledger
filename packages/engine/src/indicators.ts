import type { PricePoint } from "./types";

/**
 * Stock-style indicators from the stored hourly lowest buyouts. Each hour's
 * lowest price stands in for a trade price, so "close" means the lowest buyout
 * at the end of a period. Volume comes from the sales estimate, not from here.
 */

const HOUR_MS = 3_600_000;

export interface Candle {
  start: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Average units listed during the period (supply). */
  supply: number;
  hours: number;
}

/**
 * Candles of `periodHours` counted back from the newest point, oldest first.
 * Periods without a price are left out (gaps stay gaps).
 */
export function candles(points: readonly PricePoint[], periodHours = 24): Candle[] {
  if (!points.length) return [];
  const sorted = [...points].sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
  const end = sorted[sorted.length - 1]!.observedAt.getTime() + 1;
  const span = periodHours * HOUR_MS;
  const buckets = new Map<number, PricePoint[]>();
  for (const p of sorted) {
    const k = Math.floor((end - 1 - p.observedAt.getTime()) / span);
    const list = buckets.get(k) ?? [];
    list.push(p);
    buckets.set(k, list);
  }
  return [...buckets.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([k, ps]) => {
      const prices = ps.map((p) => p.minUnitPrice);
      return {
        start: new Date(end - (k + 1) * span),
        open: prices[0]!,
        high: Math.max(...prices),
        low: Math.min(...prices),
        close: prices[prices.length - 1]!,
        supply: Math.round(ps.reduce((n, p) => n + p.totalQuantity, 0) / ps.length),
        hours: ps.length,
      };
    });
}

/** Simple moving average; null until `n` values are in. */
export function sma(values: readonly number[], n: number): (number | null)[] {
  let sum = 0;
  return values.map((v, i) => {
    sum += v;
    if (i >= n) sum -= values[i - n]!;
    return i >= n - 1 ? sum / n : null;
  });
}

/** Relative strength index (Wilder's smoothing). Null until `n` changes are in. */
export function rsi(closes: readonly number[], n = 14): (number | null)[] {
  const out: (number | null)[] = closes.map(() => null);
  if (closes.length <= n) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i]! - closes[i - 1]!;
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= n;
  loss /= n;
  const value = () => (loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss));
  out[n] = value();
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i]! - closes[i - 1]!;
    gain = (gain * (n - 1) + Math.max(0, d)) / n;
    loss = (loss * (n - 1) + Math.max(0, -d)) / n;
    out[i] = value();
  }
  return out;
}

/** Bollinger bands: moving average ± k standard deviations. */
export function bollinger(closes: readonly number[], n = 20, k = 2): { mid: number | null; upper: number | null; lower: number | null }[] {
  return closes.map((_, i) => {
    if (i < n - 1) return { mid: null, upper: null, lower: null };
    const w = closes.slice(i - n + 1, i + 1);
    const mean = w.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
    return { mid: mean, upper: mean + k * sd, lower: Math.max(0, mean - k * sd) };
  });
}

export type RsiZone = "oversold" | "low" | "neutral" | "high" | "overbought";

export function rsiZone(v: number): RsiZone {
  if (v <= 30) return "oversold";
  if (v < 45) return "low";
  if (v <= 55) return "neutral";
  if (v < 70) return "high";
  return "overbought";
}

export interface Indicators {
  /** Hours per candle: 6 while there is under a week of history, else 24. */
  periodHours: number;
  candles: Candle[];
  /** Short and long moving averages of the candle closes (4 and 12 periods). */
  maShort: (number | null)[];
  maLong: (number | null)[];
  bands: ReturnType<typeof bollinger>;
  /** RSI(14) of the candle closes, latest value. */
  rsi: number | null;
  rsiZone: RsiZone | null;
  /** RSI over time, for a small line. */
  rsiSeries: (number | null)[];
  /** Change of the lowest price over 24 hours, 7 days and 30 days, in basis points. */
  change: { d1: number | null; d7: number | null; d30: number | null };
  high30: number | null;
  low30: number | null;
  /** How far under the 30-day high the price is, in basis points (positive = under). */
  offHighBps: number | null;
  /** How far over the 30-day low, in basis points. */
  overLowBps: number | null;
  /** Short average above the long one: prices trending up. */
  trend: "up" | "down" | "flat" | null;
  /** Where the price sits in the Bollinger band: 0 = lower band, 1 = upper band. */
  bandPosition: number | null;
  /** Supply change over 7 days, in basis points (more listed = more sellers). */
  supplyChange7dBps: number | null;
}

/** Price `hours` before the newest point (the nearest stored hour at or before it). */
function priceAgo(sorted: readonly PricePoint[], hours: number): number | null {
  const t = sorted[sorted.length - 1]!.observedAt.getTime() - hours * HOUR_MS;
  if (sorted[0]!.observedAt.getTime() > t + HOUR_MS) return null;
  let best: PricePoint | null = null;
  for (const p of sorted) if (p.observedAt.getTime() <= t + HOUR_MS / 2) best = p;
  return best?.minUnitPrice ?? null;
}

const bpsChange = (now: number, then: number | null) => (then && then > 0 ? Math.round(((now - then) / then) * 10_000) : null);

export function indicators(points: readonly PricePoint[]): Indicators | null {
  if (points.length < 2) return null;
  const sorted = [...points].sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
  const spanHours = (sorted[sorted.length - 1]!.observedAt.getTime() - sorted[0]!.observedAt.getTime()) / HOUR_MS;
  const periodHours = spanHours < 7 * 24 ? 6 : 24;
  const cs = candles(sorted, periodHours);
  const closes = cs.map((c) => c.close);
  const r = rsi(closes, 14);
  const last = r[r.length - 1] ?? null;
  const now = sorted[sorted.length - 1]!.minUnitPrice;
  const prices = sorted.map((p) => p.minUnitPrice);
  const high30 = Math.max(...prices);
  const low30 = Math.min(...prices);
  const maShort = sma(closes, 4);
  const maLong = sma(closes, 12);
  const s = maShort[maShort.length - 1];
  const l = maLong[maLong.length - 1];
  const bands = bollinger(closes, Math.min(20, Math.max(5, Math.floor(closes.length / 2))));
  const b = bands[bands.length - 1];
  const supplyNow = sorted[sorted.length - 1]!.totalQuantity;
  const t7 = sorted[sorted.length - 1]!.observedAt.getTime() - 7 * 24 * HOUR_MS;
  const supplyThen = sorted[0]!.observedAt.getTime() <= t7 + HOUR_MS ? [...sorted].reverse().find((p) => p.observedAt.getTime() <= t7 + HOUR_MS / 2)?.totalQuantity ?? null : null;
  return {
    periodHours,
    candles: cs,
    maShort,
    maLong,
    bands,
    rsi: last,
    rsiZone: last === null ? null : rsiZone(last),
    rsiSeries: r,
    change: { d1: bpsChange(now, priceAgo(sorted, 24)), d7: bpsChange(now, priceAgo(sorted, 24 * 7)), d30: bpsChange(now, spanHours >= 24 * 25 ? sorted[0]!.minUnitPrice : null) },
    high30,
    low30,
    offHighBps: high30 > 0 ? Math.round(((high30 - now) / high30) * 10_000) : null,
    overLowBps: low30 > 0 ? Math.round(((now - low30) / low30) * 10_000) : null,
    trend: s == null || l == null ? null : Math.abs(s - l) / l < 0.02 ? "flat" : s > l ? "up" : "down",
    bandPosition: b && b.upper !== null && b.lower !== null && b.upper > b.lower ? Math.min(1, Math.max(0, (now - b.lower) / (b.upper - b.lower))) : null,
    supplyChange7dBps: supplyThen ? Math.round(((supplyNow - supplyThen) / supplyThen) * 10_000) : null,
  };
}
