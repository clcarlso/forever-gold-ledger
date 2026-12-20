import { describe, expect, it } from "vitest";
import { hourLabel, hourRange, priceTiming, weekdayName, type PricePoint } from "@fgl/engine";

const end = Date.UTC(2026, 11, 20, 6); // midnight in Chicago (CST, UTC−6)
const TZ = "America/Chicago";

/** Hourly points for `days` days ending at `end`; price(localHour, localWeekday, i) gives the price. */
function series(days: number, price: (hour: number, weekday: number, i: number) => number, qty: (hour: number) => number = () => 50): PricePoint[] {
  const n = days * 24;
  return Array.from({ length: n }, (_, i) => {
    const t = new Date(end - (n - 1 - i) * 3_600_000);
    const local = new Date(t.getTime() - 6 * 3_600_000); // CST all of Nov 21–Dec 20
    return { observedAt: t, minUnitPrice: Math.round(price(local.getUTCHours(), local.getUTCDay(), i)), totalQuantity: qty(local.getUTCHours()) };
  });
}

/** Deterministic ±4% noise. */
const noise = (i: number) => 1 + (((i * 7919) % 17) - 8) / 200;

describe("priceTiming", () => {
  it("finds the cheap early-morning hours and the pricey evening hours in local time", () => {
    const pts = series(21, (h, _w, i) => 10_000 * noise(i) * (h >= 4 && h < 7 ? 0.85 : h >= 19 && h < 22 ? 1.12 : 1));
    const t = priceTiming(pts, TZ);
    expect(t.days).toBeGreaterThanOrEqual(21);
    expect(t.hourly?.strength).toBe("clear");
    expect(t.hourly?.buy).toMatchObject({ start: 4, length: 3 });
    expect(t.hourly?.sell).toMatchObject({ start: 19, length: 3 });
    expect(t.hourly!.buy!.vsNormalBps).toBeLessThan(-1000);
    expect(t.hourly!.sell!.vsNormalBps).toBeGreaterThan(800);
  });

  it("shifts the hours with the user's time zone", () => {
    const pts = series(21, (h, _w, i) => 10_000 * noise(i) * (h >= 4 && h < 7 ? 0.85 : 1));
    expect(priceTiming(pts, "UTC").hourly?.buy?.start).toBe(10);
  });

  it("is not fooled by a price that rises all month", () => {
    const pts = series(21, (_h, _w, i) => 10_000 * noise(i) * (1 + i / 300));
    const t = priceTiming(pts, TZ);
    expect(t.hourly?.strength).toBe("none");
    expect(t.hourly?.buy).toBeNull();
  });

  it("says there is no pattern for flat, noisy prices", () => {
    const t = priceTiming(series(21, (_h, _w, i) => 10_000 * noise(i)), TZ);
    expect(t.hourly?.strength).toBe("none");
    expect(t.weekly?.strength).toBe("none");
  });

  it("finds the cheapest and priciest weekday after two weeks", () => {
    const pts = series(28, (_h, w, i) => 10_000 * noise(i) * (w === 2 ? 0.88 : w === 6 ? 1.1 : 1));
    const t = priceTiming(pts, TZ);
    expect(t.weekly?.buy?.start).toBe(2);
    expect(t.weekly?.sell?.start).toBe(6);
    expect(t.weekly?.strength).not.toBe("none");
  });

  it("finds the hours with the fewest listings", () => {
    const pts = series(10, (_h, _w, i) => 10_000 * noise(i), (h) => (h >= 5 && h < 8 ? 10 : 60));
    expect(priceTiming(pts, TZ).quietHours?.start).toBe(5);
  });

  it("waits for enough days and says what is missing", () => {
    const t = priceTiming(series(3, () => 10_000), TZ);
    expect(t.hours).toBeNull();
    expect(t.weekdays).toBeNull();
    expect(t.needs).toMatch(/hours need 5 days of prices \(\d so far\)/);
    expect(t.needs).toMatch(/weekdays need 14 full days/);
    const week = priceTiming(series(7, () => 10_000), TZ);
    expect(week.hours).not.toBeNull();
    expect(week.weekdays).toBeNull();
  });

  it("labels hours and days", () => {
    expect(hourLabel(0)).toBe("12 AM");
    expect(hourLabel(13)).toBe("1 PM");
    expect(hourRange(4, 3)).toBe("4–7 AM");
    expect(hourRange(10, 3)).toBe("10 AM–1 PM");
    expect(hourRange(23, 3)).toBe("11 PM–2 AM");
    expect(weekdayName(2)).toBe("Tuesday");
    expect(weekdayName(6, true)).toBe("Sat");
  });
});
