import { describe, expect, it } from "vitest";
import { capWeights, economyReport, FCI_BASKET, healthBand, type BasketItem, type PricePoint } from "@fgl/engine";

const TZ = "America/Chicago";
const end = Date.UTC(2026, 11, 21, 6); // midnight Dec 21 in Chicago

const basket: BasketItem[] = [
  { id: 1, name: "Copper Ore", sector: "metals" },
  { id: 2, name: "Iron Ore", sector: "metals" },
  { id: 3, name: "Linen Cloth", sector: "cloth" },
  { id: 4, name: "Wool Cloth", sector: "cloth" },
  { id: 5, name: "Peacebloom", sector: "herbs" },
  { id: 6, name: "Kingsblood", sector: "herbs" },
];

/** Hourly points for `days` days ending at `end`; price(day index) gives the price that day. */
function series(days: number, price: (day: number) => number, qty = 100): PricePoint[] {
  return Array.from({ length: days * 24 }, (_, i) => ({
    observedAt: new Date(end - (days * 24 - i) * 3_600_000),
    minUnitPrice: Math.round(price(Math.floor(i / 24)) * (1 + ((i % 5) - 2) / 400)),
    totalQuantity: qty,
  }));
}

const flat = (days: number) => new Map(basket.map((b) => [b.id, series(days, () => 1000 * b.id)]));

describe("economyReport", () => {
  it("stays at 100 with healthy stability when prices are flat", () => {
    const r = economyReport({ basket, history: flat(10), timeZone: TZ });
    expect(r.days.length).toBe(10);
    expect(r.index).toBeCloseTo(100, 0);
    expect(r.buyingPowerBps).toBeGreaterThan(9_950);
    expect(r.weighting).toBe("listed");
    expect(r.health!.parts.find((p) => p.key === "stability")!.score).toBeGreaterThan(95);
    expect(r.health!.score).toBeGreaterThanOrEqual(60);
    expect(r.coveredItems).toBe(6);
  });

  it("measures inflation when everything gets 1% dearer each day, and gold buys less", () => {
    const history = new Map(basket.map((b) => [b.id, series(15, (d) => 1000 * b.id * 1.01 ** d)]));
    const r = economyReport({ basket, history, timeZone: TZ });
    expect(r.change1dBps).toBeGreaterThan(80);
    expect(r.change1dBps).toBeLessThan(120);
    expect(r.change7dBps).toBeGreaterThan(650);
    expect(r.change7dBps).toBeLessThan(800);
    expect(r.index!).toBeGreaterThan(112);
    expect(r.buyingPowerBps!).toBeLessThan(9_000);
    expect(r.monthlyPaceBps!).toBeGreaterThan(2_500);
    // Every sector rises the same.
    for (const s of r.sectors) expect(s.change7dBps!).toBeGreaterThan(600);
  });

  it("follows one sector's spike in that sector and names the item driving it", () => {
    const history = flat(10);
    history.set(6, series(10, (d) => (d >= 7 ? 12_000 : 6_000)));
    const r = economyReport({ basket, history, timeZone: TZ });
    const herbs = r.sectors.find((s) => s.sector === "herbs")!;
    const cloth = r.sectors.find((s) => s.sector === "cloth")!;
    expect(herbs.change7dBps!).toBeGreaterThan(2_000);
    expect(Math.abs(cloth.change7dBps!)).toBeLessThan(100);
    expect(r.drivers[0]!.name).toBe("Kingsblood");
    expect(r.drivers[0]!.changeBps).toBeGreaterThan(9_000);
    expect(r.index!).toBeGreaterThan(100);
  });

  it("ignores an item missing for a day instead of jerking the index", () => {
    const history = flat(8);
    history.set(3, history.get(3)!.filter((p) => p.observedAt.getTime() < end - 4 * 86_400_000 || p.observedAt.getTime() >= end - 3 * 86_400_000));
    const r = economyReport({ basket, history, timeZone: TZ });
    for (const d of r.days) expect(Math.abs(d.changeBps)).toBeLessThan(50);
  });

  it("weights by gold traded once there are sales estimates, and scores activity", () => {
    const history = flat(10);
    const sales = new Map(
      basket.map((b) => [
        b.id,
        Array.from({ length: 10 * 24 }, (_, i) => ({
          observedAt: new Date(end - (10 * 24 - i) * 3_600_000),
          intervalMinutes: 60,
          soldQuantity: b.id === 1 ? 10 : 1,
          soldCopper: (b.id === 1 ? 10 : 1) * 1000 * b.id * (i >= 9 * 24 ? 2 : 1),
        })),
      ]),
    );
    const r = economyReport({ basket, history, sales, timeZone: TZ });
    expect(r.weighting).toBe("traded");
    expect(r.days.at(-1)!.tradedCopper).toBeGreaterThan(r.days.at(-2)!.tradedCopper!);
    const activity = r.health!.parts.find((p) => p.key === "activity")!;
    expect(activity.score).toBe(100);
    expect(activity.note).toMatch(/more gold traded/);
  });

  it("says what is missing with no data", () => {
    const r = economyReport({ basket, history: new Map(), timeZone: TZ });
    expect(r.index).toBeNull();
    expect(r.health).toBeNull();
    expect(r.needs).toMatch(/hourly prices/);
  });
});

describe("capWeights", () => {
  it("caps a dominant item and shares the excess out", () => {
    const raw = new Map(Array.from({ length: 20 }, (_, i) => [i, i === 0 ? 1000 : 1] as [number, number]));
    const w = capWeights(raw, 0.08);
    expect(w.get(0)).toBeCloseTo(0.08, 5);
    const total = [...w.values()].reduce((a, v) => a + v, 0);
    expect(total).toBeCloseTo(1, 6);
    for (const v of w.values()) expect(v).toBeLessThanOrEqual(0.08 + 1e-9);
  });

  it("falls back to equal weights when there are too few items for the cap", () => {
    const w = capWeights(new Map([[1, 10], [2, 1]]), 0.08);
    expect(w.get(1)).toBeCloseTo(0.5);
  });
});

describe("basket", () => {
  it("has unique ids across six sectors", () => {
    expect(new Set(FCI_BASKET.map((b) => b.id)).size).toBe(FCI_BASKET.length);
    expect(new Set(FCI_BASKET.map((b) => b.sector)).size).toBe(6);
  });

  it("bands health scores", () => {
    expect(healthBand(85)).toBe("booming");
    expect(healthBand(65)).toBe("healthy");
    expect(healthBand(45)).toBe("mixed");
    expect(healthBand(25)).toBe("weak");
    expect(healthBand(5)).toBe("stressed");
  });
});
