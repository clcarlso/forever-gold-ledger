import { describe, expect, it } from "vitest";
import { priceTiming, type PricePoint } from "@fgl/engine";
import { timingPng, timingSvg } from "../src/timing-chart";

const end = Date.UTC(2026, 11, 20, 6);
/** 21 days of hourly prices, cheap 4–7 AM and pricey 7–10 PM UTC, cheap on Tuesdays. */
function series(days: number): PricePoint[] {
  const n = days * 24;
  return Array.from({ length: n }, (_, i) => {
    const t = new Date(end - (n - 1 - i) * 3_600_000);
    const h = t.getUTCHours();
    const f = (h >= 4 && h < 7 ? 0.85 : h >= 19 && h < 22 ? 1.12 : 1) * (t.getUTCDay() === 2 ? 0.9 : 1) * (1 + (((i * 7919) % 17) - 8) / 200);
    return { observedAt: t, minUnitPrice: Math.round(10_000 * f), totalQuantity: 40 };
  });
}

describe("best-times chart", () => {
  it("draws hour and weekday bars with the buy and list windows named", () => {
    const svg = timingSvg(priceTiming(series(21), "UTC"), { credit: "Data: Blizzard" })!;
    expect(svg).toContain("By hour (your time)");
    expect(svg).toContain("By day of week");
    expect(svg).toContain(">BUY<");
    expect(svg).toContain(">LIST<");
    expect(svg).toContain(">Tue<");
    expect(svg).toContain("Data: Blizzard");
  });

  it("asks for two weeks before drawing weekdays, and draws nothing without hours", async () => {
    expect(timingSvg(priceTiming(series(7), "UTC"))).toContain("Needs two weeks of prices");
    expect(timingSvg(priceTiming(series(2), "UTC"))).toBeNull();
    const png = await timingPng(priceTiming(series(21), "UTC"));
    expect(png?.subarray(1, 4).toString()).toBe("PNG");
  });
});
