import { localDayKey, toLocal } from "@fgl/core";
import { mad, median } from "./stats";
import type { PricePoint } from "./types";

/**
 * Seasonality: is an item usually cheaper at some hours of the day or days of
 * the week? Each hourly lowest price is compared with the item's own normal
 * price around that moment (the median of the surrounding day, or week for
 * weekdays), so a price that is simply rising or falling over the month does
 * not look like a time-of-day pattern. Hours and weekdays are in the user's
 * time zone, so daylight saving is handled.
 */

/** How sure the pattern is: none = prices are about the same at any time. */
export type TimingStrength = "none" | "weak" | "clear";

export interface TimingSlot {
  /** Hour of day 0-23, or weekday 0-6 (0 = Sunday). */
  key: number;
  /** Hourly prices that fell in this slot (for weekdays: days). */
  samples: number;
  /** Typical price in this slot against normal, in basis points (−500 = 5% cheaper). Null with too few samples. */
  vsNormalBps: number | null;
  /** Typical number of units listed against normal, in basis points (hours only). */
  supplyVsNormalBps: number | null;
}

export interface TimingWindow {
  /** First hour (0-23) of a 3-hour window, or the weekday. */
  start: number;
  /** Hours in the window (1 for a weekday). */
  length: number;
  /** Typical price in the window against normal, in basis points. */
  vsNormalBps: number;
}

export interface TimingPattern {
  /** Cheapest window (buy) and priciest window (list). Null when there is no pattern. */
  buy: TimingWindow | null;
  sell: TimingWindow | null;
  /** Typical gap between the priciest and cheapest window, in basis points. */
  swingBps: number;
  strength: TimingStrength;
}

export interface PriceTiming {
  timeZone: string;
  samples: number;
  /** Distinct local days with at least one price. */
  days: number;
  /** 24 slots, midnight first. Null until there are enough days. */
  hours: TimingSlot[] | null;
  /** 7 slots, Sunday first. Null until there are two weeks. */
  weekdays: TimingSlot[] | null;
  hourly: TimingPattern | null;
  weekly: TimingPattern | null;
  /** 3-hour window with the fewest units listed (less competition when listing). */
  quietHours: TimingWindow | null;
  /** What is still missing, in plain words (empty when both patterns could be checked). */
  needs: string;
}

/** Days of hourly prices before hour-of-day patterns are looked for. */
export const TIMING_MIN_DAYS_HOURS = 5;
/** Days before weekday patterns are looked for (every weekday seen twice). */
export const TIMING_MIN_DAYS_WEEKDAYS = 14;
/** Width of the buy / list windows, in hours. */
export const TIMING_WINDOW_HOURS = 3;

const HOUR_MS = 3_600_000;
/** Hourly samples a local day needs before its median counts for the weekday pattern. */
const MIN_POINTS_PER_DAY = 12;

const bps = (ratio: number) => Math.round((ratio - 1) * 10_000);

/** Median of the values whose time is within ±half of t (both arrays sorted by time). */
function centeredMedians(times: readonly number[], values: readonly number[], halfMs: number): number[] {
  const out: number[] = [];
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    while (times[lo]! < t - halfMs) lo++;
    while (hi < times.length && times[hi]! <= t + halfMs) hi++;
    out.push(median(values.slice(lo, hi))!);
  }
  return out;
}

/** Robust spread (≈ standard deviation) of basis-point values. */
function sigma(values: readonly number[]): number {
  return 1.4826 * (mad(values) ?? 0);
}

/**
 * Best and worst circular window of `len` slots by average typical price.
 * The swing is judged against noise: the slots' own spread over √samples.
 */
function pattern(slots: readonly TimingSlot[], len: number, noise: number, minSwingBps: { weak: number; clear: number }): TimingPattern | null {
  const n = slots.length;
  if (slots.some((s) => s.vsNormalBps === null)) return null;
  const windows = slots.map((_, start) => {
    const part = Array.from({ length: len }, (_, k) => slots[(start + k) % n]!);
    return {
      start,
      length: len,
      vsNormalBps: Math.round(part.reduce((s, p) => s + p.vsNormalBps!, 0) / len),
      samples: part.reduce((s, p) => s + p.samples, 0),
    };
  });
  const buy = windows.reduce((a, b) => (b.vsNormalBps < a.vsNormalBps ? b : a));
  const sell = windows.reduce((a, b) => (b.vsNormalBps > a.vsNormalBps ? b : a));
  const swingBps = sell.vsNormalBps - buy.vsNormalBps;
  // Standard error of a median ≈ 1.25 σ / √n; the gap of two such windows adds both.
  const se = 1.25 * noise * Math.sqrt(1 / Math.max(1, buy.samples) + 1 / Math.max(1, sell.samples));
  const strength: TimingStrength =
    swingBps >= minSwingBps.clear && swingBps >= 3 * se ? "clear" : swingBps >= minSwingBps.weak && swingBps >= 2 * se ? "weak" : "none";
  const strip = (w: (typeof windows)[number]): TimingWindow => ({ start: w.start, length: w.length, vsNormalBps: w.vsNormalBps });
  return strength === "none" ? { buy: null, sell: null, swingBps, strength } : { buy: strip(buy), sell: strip(sell), swingBps, strength };
}

/**
 * Hour-of-day and weekday patterns of an item's hourly lowest buyout.
 * `opts.minSwingBps` sets how big a gap counts (default: 3% weak, 6% clear),
 * so a 1% wobble is never sold as a "best time".
 */
export function priceTiming(history: readonly PricePoint[], timeZone: string, opts: { minSwingBps?: { weak: number; clear: number } } = {}): PriceTiming {
  const minSwing = opts.minSwingBps ?? { weak: 300, clear: 600 };
  const points = history.filter((p) => p.minUnitPrice > 0).sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
  const times = points.map((p) => p.observedAt.getTime());
  const local = points.map((p) => toLocal(p.observedAt, timeZone));
  const dayKeys = points.map((p) => localDayKey(p.observedAt, timeZone));
  const days = new Set(dayKeys).size;

  // --- Hour of day: each price against the median of the 24 hours around it.
  let hours: TimingSlot[] | null = null;
  let hourly: TimingPattern | null = null;
  let quietHours: TimingWindow | null = null;
  if (days >= TIMING_MIN_DAYS_HOURS) {
    const base = centeredMedians(times, points.map((p) => p.minUnitPrice), 12 * HOUR_MS);
    const baseQty = centeredMedians(times, points.map((p) => p.totalQuantity), 12 * HOUR_MS);
    const rel = points.map((p, i) => bps(p.minUnitPrice / base[i]!));
    const relQty = points.map((p, i) => (baseQty[i]! > 0 ? bps(p.totalQuantity / baseQty[i]!) : null));
    const byHour = Array.from({ length: 24 }, () => ({ rel: [] as number[], qty: [] as number[], days: new Set<string>() }));
    points.forEach((_, i) => {
      const slot = byHour[local[i]!.hour]!;
      slot.rel.push(rel[i]!);
      if (relQty[i] !== null) slot.qty.push(relQty[i]!);
      slot.days.add(dayKeys[i]!);
    });
    hours = byHour.map((s, key) => {
      const enough = s.days.size >= 3;
      return {
        key,
        samples: s.rel.length,
        vsNormalBps: enough ? median(s.rel) : null,
        supplyVsNormalBps: enough ? median(s.qty) : null,
      };
    });
    hourly = pattern(hours, TIMING_WINDOW_HOURS, sigma(rel), minSwing);
    if (hours.every((h) => h.supplyVsNormalBps !== null)) {
      const q = pattern(
        hours.map((h) => ({ ...h, vsNormalBps: h.supplyVsNormalBps })),
        TIMING_WINDOW_HOURS,
        sigma(relQty.filter((v): v is number => v !== null)),
        { weak: 1000, clear: 2000 },
      );
      quietHours = q?.buy ?? null;
    }
  }

  // --- Weekday: each local day's median against the median of the week around it.
  let weekdays: TimingSlot[] | null = null;
  let weekly: TimingPattern | null = null;
  const dayList = [...new Set(dayKeys)];
  const dayMedian = dayList
    .map((key) => {
      const idx = dayKeys.flatMap((k, i) => (k === key ? [i] : []));
      const l = local[idx[0]!]!;
      return {
        noon: Date.UTC(l.year, l.month - 1, l.day, 12),
        weekday: new Date(Date.UTC(l.year, l.month - 1, l.day)).getUTCDay(),
        points: idx.length,
        median: median(idx.map((i) => points[i]!.minUnitPrice))!,
      };
    })
    .filter((d) => d.points >= MIN_POINTS_PER_DAY);
  if (dayMedian.length >= TIMING_MIN_DAYS_WEEKDAYS) {
    const base = centeredMedians(
      dayMedian.map((d) => d.noon),
      dayMedian.map((d) => d.median),
      3.5 * 24 * HOUR_MS,
    );
    const rel = dayMedian.map((d, i) => bps(d.median / base[i]!));
    const byDay = Array.from({ length: 7 }, () => [] as number[]);
    dayMedian.forEach((d, i) => byDay[d.weekday]!.push(rel[i]!));
    weekdays = byDay.map((r, key) => ({ key, samples: r.length, vsNormalBps: r.length >= 2 ? median(r) : null, supplyVsNormalBps: null }));
    weekly = pattern(weekdays, 1, sigma(rel), minSwing);
  }

  const needs: string[] = [];
  if (!hours) needs.push(`hours need ${TIMING_MIN_DAYS_HOURS} days of prices (${days} so far)`);
  else if (!hourly) needs.push("some hours have too few prices yet");
  if (!weekdays) needs.push(`weekdays need ${TIMING_MIN_DAYS_WEEKDAYS} full days (${dayMedian.length} so far)`);
  else if (!weekly) needs.push("some weekdays have been seen only once");
  return { timeZone, samples: points.length, days, hours, weekdays, hourly, weekly, quietHours, needs: needs.join("; ") };
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Tuesday" (weekday 0-6, Sunday first). */
export function weekdayName(day: number, short = false): string {
  const name = WEEKDAYS[((day % 7) + 7) % 7]!;
  return short ? name.slice(0, 3) : name;
}

/** "4 AM", "12 PM" (hour 0-23). */
export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
}

/** "4–7 AM", "10 AM–1 PM", "11 PM–2 AM": a window of hours, end exclusive. */
export function hourRange(start: number, length: number): string {
  const a = hourLabel(start);
  const b = hourLabel(start + length);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)}–${b}` : `${a}–${b}`;
}
