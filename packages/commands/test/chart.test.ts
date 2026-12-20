import { describe, expect, it } from "vitest";
import { priceSignals, priceTrend } from "@fgl/engine";
import { axisMoney, trendPng, trendSvg } from "../src/chart";

const end = Date.UTC(2026, 11, 20, 12);
const points = Array.from({ length: 72 }, (_, i) => ({ observedAt: new Date(end - (71 - i) * 3_600_000), minUnitPrice: 12_000 + (i % 5) * 300, totalQuantity: 10 }));

describe("price chart", () => {
  it("labels money compactly", () => {
    expect(axisMoney(1_250_000)).toBe("125g");
    expect(axisMoney(12_000)).toBe("1g 20s");
    expect(axisMoney(4_500)).toBe("45s");
    expect(axisMoney(30)).toBe("30c");
  });

  it("draws the line, normal band, median and current price", () => {
    const svg = trendSvg(priceTrend(points, 9_000), { credit: "Data: Blizzard", timeZone: "UTC" })!;
    expect(svg).toContain("normal");
    expect(svg).toContain("now");
    expect(svg).toContain("90s");
    expect(svg).toContain("Data: Blizzard");
    expect(svg).toContain("Dec 17");
  });

  it("draws the usual floor and ceiling when signals are given", () => {
    const week = Array.from({ length: 24 * 7 }, (_, i) => ({ observedAt: new Date(end - (24 * 7 - 1 - i) * 3_600_000), minUnitPrice: 10_000 + (i % 24) * 100, totalQuantity: 10 }));
    const signals = priceSignals(week, 9_000);
    expect(signals.signal).toBe("buy-dip");
    const svg = trendSvg(priceTrend(week, 9_000), { signals, timeZone: "UTC" })!;
    expect(svg).toContain(">floor<");
    expect(svg).toContain(">ceiling<");
    expect(trendSvg(priceTrend(week, 9_000), { timeZone: "UTC" })).not.toContain(">floor<");
  });

  it("renders a PNG, and nothing without history", async () => {
    const png = await trendPng(priceTrend(points, null));
    expect(png?.subarray(1, 4).toString()).toBe("PNG");
    expect(await trendPng(priceTrend(points.slice(0, 1), null))).toBeNull();
  });
});
