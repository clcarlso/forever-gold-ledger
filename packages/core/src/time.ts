/**
 * Time-zone helpers built on Intl, so daylight saving changes in
 * America/Chicago (or any IANA zone) are handled without extra libraries.
 */
export const DEFAULT_TIMEZONE = "America/Chicago";

export interface LocalDateTime {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second?: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(timeZone, f);
  }
  return f;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock parts of an instant in a time zone. */
export function toLocal(instant: Date, timeZone: string): Required<LocalDateTime> {
  const parts = partsFormatter(timeZone).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

/** Offset of the zone from UTC at an instant, in minutes (CST = -360, CDT = -300). */
export function offsetMinutes(instant: Date, timeZone: string): number {
  const l = toLocal(instant, timeZone);
  const asUtc = Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute, l.second);
  const truncated = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60_000);
}

/**
 * Convert a wall-clock time in a zone to an instant.
 * - A time skipped by spring-forward (e.g. 2:30 AM on the change day) moves
 *   forward by the gap (3:30 AM CDT).
 * - A repeated time at fall-back (1:30 AM) resolves to the first occurrence.
 */
export function fromLocal(local: LocalDateTime, timeZone: string): Date {
  const naive = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second ?? 0);
  const candidates = new Set<number>();
  for (const probe of [naive - 36 * 3600_000, naive, naive + 36 * 3600_000]) {
    candidates.add(offsetMinutes(new Date(probe), timeZone));
  }
  const matches: number[] = [];
  for (const off of candidates) {
    const t = naive - off * 60_000;
    const back = toLocal(new Date(t), timeZone);
    if (
      back.year === local.year &&
      back.month === local.month &&
      back.day === local.day &&
      back.hour === local.hour &&
      back.minute === local.minute
    ) {
      matches.push(t);
    }
  }
  if (matches.length > 0) return new Date(Math.min(...matches));
  // Nonexistent local time (spring-forward gap): use the offset before the gap.
  const before = offsetMinutes(new Date(naive - 12 * 3600_000), timeZone);
  return new Date(naive - before * 60_000);
}

/** Next instant strictly after `after` whose local time is hour:minute in the zone. */
export function nextLocalTime(after: Date, hour: number, minute: number, timeZone: string): Date {
  const l = toLocal(after, timeZone);
  for (let addDays = 0; addDays < 3; addDays++) {
    const day = new Date(Date.UTC(l.year, l.month - 1, l.day + addDays));
    const candidate = fromLocal(
      { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour, minute },
      timeZone,
    );
    if (candidate.getTime() > after.getTime()) return candidate;
  }
  throw new Error("unreachable: no next local time within 3 days");
}

/** YYYY-MM-DD of the instant in the zone (used to group daily P&L and dedupe daily jobs). */
export function localDayKey(instant: Date, timeZone: string): string {
  const l = toLocal(instant, timeZone);
  return `${l.year}-${String(l.month).padStart(2, "0")}-${String(l.day).padStart(2, "0")}`;
}

/** e.g. "Dec 20, 12:03 AM CST" */
export function formatLocal(instant: Date, timeZone: string = DEFAULT_TIMEZONE): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(instant);
}

/** "35m", "2h 5m", "3d 4h" */
export function formatAge(ms: number): string {
  if (ms < 0) ms = 0;
  const totalMinutes = Math.floor(ms / 60_000);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 48) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH ? `${days}d ${remH}h` : `${days}d`;
}
