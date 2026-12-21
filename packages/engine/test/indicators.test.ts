import { describe, expect, it } from "vitest";
import { bollinger, candles, indicators, rsi, rsiZone, sma } from "../src/indicators";

const start = Date.UTC(2026, 11, 1);
const hours = (prices: number[]) => prices.map((p, i) => ({ observedAt: new Date(start + i * 3_600_000), minUnitPrice: p, totalQuantity: 100 + i }));

describe("stock-style indicators", () => {
  it("builds daily candles with open, high, low and close", () => {
    const pts = hours(Array.from({ length: 48 }, (_, i) => 100 + i));
    const cs = candles(pts, 24);
    expect(cs).toHaveLength(2);
    expect(cs[1]).toMatchObject({ open: 124, close: 147, high: 147, low: 124, hours: 24 });
  });

  it("moving average, RSI and Bollinger bands behave like the textbook ones", () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
    const up = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(rsi(up, 14).at(-1)).toBe(100);
    const down = [...up].reverse();
    expect(rsi(down, 14).at(-1)).toBe(0);
    expect(rsiZone(25)).toBe("oversold");
    expect(rsiZone(75)).toBe("overbought");
    const b = bollinger([10, 10, 10, 10, 10], 5).at(-1)!;
    expect(b).toEqual({ mid: 10, upper: 10, lower: 10 });
  });

  it("reads a month of hourly prices: change, range, trend and RSI", () => {
    // 30 days rising from 100 to ~400, then a sharp three-day drop.
    const prices = Array.from({ length: 27 * 24 }, (_, i) => 100 + i / 2).concat(Array.from({ length: 72 }, (_, i) => 420 - i * 3));
    const ind = indicators(hours(prices))!;
    expect(ind.periodHours).toBe(24);
    expect(ind.candles.length).toBe(30);
    expect(ind.change.d1).toBeLessThan(0);
    expect(ind.change.d30).toBeGreaterThan(0);
    expect(ind.high30).toBeGreaterThan(ind.low30!);
    expect(ind.offHighBps).toBeGreaterThan(0);
    expect(ind.rsi).not.toBeNull();
    expect(ind.supplyChange7dBps).toBeGreaterThan(0);
  });

  it("uses 6-hour candles while there is under a week of history", () => {
    expect(indicators(hours(Array.from({ length: 48 }, () => 100)))!.periodHours).toBe(6);
    expect(indicators(hours([100]))).toBeNull();
  });
});
