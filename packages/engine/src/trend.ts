import { median, quantile } from "./stats";
import type { PricePoint } from "./types";

/** How the current price compares with the item's normal price. */
export type TrendVerdict = "very-cheap" | "cheap" | "normal" | "pricey" | "very-pricey" | "unknown";

export interface PriceTrend {
  /** Hourly lowest buyouts, oldest first (one per stored snapshot). */
  points: PricePoint[];
  samples: number;
  /** Hours from the first to the last point. */
  spanHours: number;
  /** Median of the hourly lowest buyouts: the "normal" price. */
  median: number | null;
  /** Normal range: the middle half of hourly prices (25th to 75th percentile). */
  p25: number | null;
  p75: number | null;
  /** 10th and 90th percentile: below or above these is unusual. */
  p10: number | null;
  p90: number | null;
  /** Price the verdict is about (lowest buyout right now). */
  current: number | null;
  /** (current − median) / median, in basis points. */
  vsMedianBps: number | null;
  /** Change of the daily median: last 24h against the 24h a week earlier, in basis points. */
  change7dBps: number | null;
  /** One median per 24 hours, counted back from the newest point (for sparklines). */
  daily: (number | null)[];
  verdict: TrendVerdict;
  /** Plain-language explanation of the verdict. */
  reason: string;
}

/** At least a day of hourly prices before a verdict is given. */
export const TREND_MIN_SAMPLES = 24;
export const TREND_MIN_SPAN_HOURS = 24;

const DAY_MS = 86_400_000;

/**
 * Compare the current lowest buyout with the item's stored hourly history.
 * Cheap means both well under the median and in the bottom quarter (or tenth)
 * of hours, so a normally jumpy item is not called cheap for a routine dip.
 */
export function priceTrend(history: readonly PricePoint[], current: number | null, opts: { days?: number } = {}): PriceTrend {
  const points = history.filter((p) => p.minUnitPrice > 0).sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
  const prices = points.map((p) => p.minUnitPrice);
  const first = points[0];
  const last = points[points.length - 1];
  const spanHours = first && last ? (last.observedAt.getTime() - first.observedAt.getTime()) / 3_600_000 : 0;
  const med = median(prices);
  const p10 = quantile(prices, 0.1);
  const p25 = quantile(prices, 0.25);
  const p75 = quantile(prices, 0.75);
  const p90 = quantile(prices, 0.9);
  const now = current ?? last?.minUnitPrice ?? null;
  const vsMedianBps = med && now !== null ? Math.round(((now - med) / med) * 10_000) : null;

  const days = opts.days ?? Math.max(1, Math.ceil(spanHours / 24));
  const daily: (number | null)[] = [];
  if (last) {
    const end = last.observedAt.getTime();
    for (let d = days - 1; d >= 0; d--) {
      const hi = end - d * DAY_MS;
      const lo = hi - DAY_MS;
      daily.push(median(points.filter((p) => p.observedAt.getTime() > lo && p.observedAt.getTime() <= hi).map((p) => p.minUnitPrice)));
    }
  }
  const lastDay = daily[daily.length - 1] ?? null;
  const weekAgo = daily.length >= 8 ? daily[daily.length - 8]! : null;
  const change7dBps = lastDay !== null && weekAgo ? Math.round(((lastDay - weekAgo) / weekAgo) * 10_000) : null;

  let verdict: TrendVerdict = "unknown";
  let reason: string;
  if (now === null) reason = "Nothing is listed right now.";
  else if (points.length < TREND_MIN_SAMPLES || spanHours < TREND_MIN_SPAN_HOURS || med === null) {
    reason = `Only ${points.length} hourly price${points.length === 1 ? "" : "s"} stored so far; a verdict needs at least a day.`;
  } else {
    const diff = vsMedianBps!;
    if (diff <= -3000 && now <= p10!) verdict = "very-cheap";
    else if (diff <= -1000 && now <= p25!) verdict = "cheap";
    else if (diff >= 3000 && now >= p90!) verdict = "very-pricey";
    else if (diff >= 1000 && now >= p75!) verdict = "pricey";
    else verdict = "normal";
    const pctText = `${Math.abs(Math.round(diff / 100))}%`;
    const span = spanHours >= 48 ? `${Math.round(spanHours / 24)}-day` : `${Math.round(spanHours)}-hour`;
    const above = Math.round((prices.filter((p) => p > now).length / prices.length) * 100);
    const below = Math.round((prices.filter((p) => p < now).length / prices.length) * 100);
    reason =
      verdict === "normal"
        ? `Within the usual range of the last ${spanHours >= 48 ? `${Math.round(spanHours / 24)} days` : `${Math.round(spanHours)} hours`}.`
        : diff < 0
          ? `${pctText} under the ${span} median; cheaper than ${above}% of hours.`
          : `${pctText} over the ${span} median; pricier than ${below}% of hours.`;
  }
  return { points, samples: points.length, spanHours, median: med, p10, p25, p75, p90, current: now, vsMedianBps, change7dBps, daily, verdict, reason };
}

const BARS = "▁▂▃▄▅▆▇█";

/** A one-line text chart (▁▂▃▅▇) of the values; gaps are shown as a space. */
export function sparkline(values: readonly (number | null)[]): string {
  const known = values.filter((v): v is number => v !== null);
  if (!known.length) return "";
  const lo = Math.min(...known);
  const hi = Math.max(...known);
  return values
    .map((v) => {
      if (v === null) return " ";
      if (hi === lo) return BARS[3];
      return BARS[Math.min(BARS.length - 1, Math.floor(((v - lo) / (hi - lo)) * BARS.length))];
    })
    .join("");
}
