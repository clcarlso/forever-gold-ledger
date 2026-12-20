import { describe, expect, it } from "vitest";
import { movingAverages, priceSignals, supportResistance, volatility, type PricePoint } from "@fgl/engine";

const end = Date.UTC(2026, 11, 20, 12);
const HOUR = 3_600_000;

/** Hourly points, oldest first, price from `f(hourIndex)`. */
function hourly(hours: number, f: (i: number) => number): PricePoint[] {
  return Array.from({ length: hours }, (_, i) => ({ observedAt: new Date(end - (hours - 1 - i) * HOUR), minUnitPrice: Math.round(f(i)), totalQuantity: 20 }));
}

/** Each day swings 90%..110% of base over its hours (low at night, high in the evening). */
const dayCycle = (base: number) => (i: number) => base * (1 + 0.1 * Math.sin(((i % 24) / 24) * 2 * Math.PI));

describe("volatility", () => {
  it("calls a flat daily price steady", () => {
    const v = volatility(hourly(24 * 10, dayCycle(10_000)));
    expect(v.level).toBe("steady");
    expect(v.dailySwingBps).toBeLessThan(300);
    expect(v.changes).toBeGreaterThanOrEqual(8);
  });

  it("calls an item whose typical price jumps 20% day to day wild", () => {
    const v = volatility(hourly(24 * 10, (i) => (Math.floor(i / 24) % 2 ? 12_000 : 10_000)));
    expect(v.level).toBe("wild");
    expect(v.dailySwingBps).toBeGreaterThanOrEqual(1500);
  });

  it("needs a few days", () => {
    expect(volatility(hourly(30, () => 100)).level).toBe("unknown");
    expect(volatility([]).level).toBe("unknown");
  });
});

describe("movingAverages", () => {
  it("sees a rising price as up and a flat one as flat", () => {
    const rising = movingAverages(hourly(24 * 7, (i) => 10_000 + i * 20));
    expect(rising.direction).toBe("up");
    expect(rising.ma24h!).toBeGreaterThan(rising.ma7d!);
    expect(movingAverages(hourly(24 * 7, dayCycle(10_000))).direction).toBe("flat");
  });

  it("leaves the 7-day average out with under two days", () => {
    const m = movingAverages(hourly(30, () => 500));
    expect(m.ma24h).toBe(500);
    expect(m.ma7d).toBeNull();
    expect(m.direction).toBe("unknown");
  });
});

describe("supportResistance", () => {
  it("finds the usual daily low and high, ignoring a single stray listing", () => {
    const pts = hourly(24 * 10, dayCycle(10_000));
    pts[50]!.minUnitPrice = 1; // a 1c undercut
    const s = supportResistance(pts);
    expect(s.days).toBe(9);
    expect(s.support!).toBeGreaterThan(9_000);
    expect(s.support!).toBeLessThan(9_400);
    expect(s.resistance!).toBeGreaterThan(10_600);
    expect(s.resistance!).toBeLessThan(11_000);
  });
});

describe("priceSignals", () => {
  const steady = hourly(24 * 14, dayCycle(10_000));

  it("gives a buy signal when the price dips under its floor without a slide", () => {
    const s = priceSignals(steady, 8_000);
    expect(s.signal).toBe("buy-dip");
    expect(s.breakBps!).toBeGreaterThan(1000);
    expect(s.reason).toMatch(/% under its usual floor and not in a slide\.$/);
  });

  it("warns instead when the dip is part of a slide", () => {
    // Steady for 13 days, then the last day drops 30%.
    const crash = hourly(24 * 14, (i) => (i >= 24 * 13 ? 7_000 : dayCycle(10_000)(i)));
    const s = priceSignals(crash, 6_800);
    expect(s.averages.direction).toBe("down");
    expect(s.signal).toBe("falling");
    expect(s.reason).toMatch(/Wait for it to level off/);
  });

  it("gives a sell signal over the ceiling and none in between", () => {
    expect(priceSignals(steady, 12_500).signal).toBe("sell-high");
    expect(priceSignals(steady, 10_000).signal).toBe("in-range");
  });

  it("waits for enough history", () => {
    const s = priceSignals(hourly(48, () => 100), 50);
    expect(s.signal).toBe("unknown");
    expect(s.reason).toMatch(/Needs 4 days/);
    expect(priceSignals([], null).reason).toBe("Nothing is listed right now.");
  });
});
