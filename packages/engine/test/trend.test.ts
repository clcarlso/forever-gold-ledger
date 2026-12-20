import { describe, expect, it } from "vitest";
import { priceTrend, sparkline, type PricePoint } from "@fgl/engine";

const end = Date.UTC(2026, 11, 20, 12);
/** `hours` hourly points around `base`, alternating ±5%. */
function series(hours: number, base: number): PricePoint[] {
  return Array.from({ length: hours }, (_, i) => ({
    observedAt: new Date(end - (hours - 1 - i) * 3_600_000),
    minUnitPrice: Math.round(base * (i % 2 ? 1.05 : 0.95)),
    totalQuantity: 50,
  }));
}

describe("priceTrend", () => {
  it("calls a price well under the 30-day median cheap", () => {
    const t = priceTrend(series(720, 10_000), 7_000, { days: 30 });
    expect(t.verdict).toBe("very-cheap");
    expect(t.median).toBe(10_000);
    expect(t.vsMedianBps).toBe(-3000);
    expect(t.reason).toBe("30% under the 30-day median; cheaper than 100% of hours.");
    expect(t.daily).toHaveLength(30);
    expect(priceTrend(series(720, 10_000), 8_800).verdict).toBe("cheap");
  });

  it("calls ordinary prices normal and high ones pricey", () => {
    expect(priceTrend(series(720, 10_000), 10_400).verdict).toBe("normal");
    expect(priceTrend(series(720, 10_000), 11_500).verdict).toBe("pricey");
    expect(priceTrend(series(720, 10_000), 14_000).verdict).toBe("very-pricey");
  });

  it("gives no verdict with less than a day of history or nothing listed", () => {
    const short = priceTrend(series(10, 10_000), 5_000);
    expect(short.verdict).toBe("unknown");
    expect(short.reason).toMatch(/Only 10 hourly prices/);
    expect(priceTrend(series(720, 10_000), null).current).toBe(10_500);
    expect(priceTrend([], null).reason).toBe("Nothing is listed right now.");
  });

  it("measures the week's change from daily medians", () => {
    const rising = Array.from({ length: 24 * 10 }, (_, i) => ({ observedAt: new Date(end - (239 - i) * 3_600_000), minUnitPrice: 10_000 + i * 10, totalQuantity: 1 }));
    const t = priceTrend(rising, null, { days: 10 });
    expect(t.change7dBps).toBeGreaterThan(1000);
  });
});

describe("sparkline", () => {
  it("scales values to block characters and leaves gaps blank", () => {
    expect(sparkline([1, 2, 3, null, 8])).toBe("▁▂▃ █");
    expect(sparkline([5, 5])).toBe("▄▄");
    expect(sparkline([])).toBe("");
  });
});
