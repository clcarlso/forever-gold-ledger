import { describe, expect, it } from "vitest";
import { economyReport, type BasketItem, type PricePoint } from "@fgl/engine";
import { economyPng, economySvg } from "../src/economy-chart";

const end = Date.UTC(2026, 11, 21, 0);
const basket: BasketItem[] = [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: `Item ${id}`, sector: id < 3 ? "metals" : id < 5 ? "cloth" : "herbs" }));
function series(days: number, id: number): PricePoint[] {
  return Array.from({ length: days * 24 }, (_, i) => ({
    observedAt: new Date(end - (days * 24 - i) * 3_600_000),
    minUnitPrice: Math.round(1000 * id * 1.005 ** Math.floor(i / 24) * (1 + ((i * 7919) % 9) / 300)),
    totalQuantity: 100,
  }));
}
const report = (days: number) => economyReport({ basket, history: new Map(basket.map((b) => [b.id, series(days, b.id)])), timeZone: "UTC" });

describe("economy chart", () => {
  it("draws the index with its 100 line and the health score with named bands", async () => {
    const svg = economySvg(report(20), { credit: "Data: Blizzard" })!;
    expect(svg).toContain("Forever Commodity Index");
    expect(svg).toContain("Economy health");
    expect(svg).toContain(">100<");
    for (const band of ["Booming", "Healthy", "Mixed", "Weak", "Stressed"]) expect(svg).toContain(`>${band}<`);
    expect(svg).toContain("Data: Blizzard");
    const png = await economyPng(report(20));
    expect(png?.subarray(1, 4).toString()).toBe("PNG");
  });

  it("draws nothing with under two days", () => {
    expect(economySvg(report(1))).toBeNull();
  });
});
