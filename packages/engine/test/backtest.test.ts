import { describe, expect, it } from "vitest";
import { backtestDeals, DEFAULT_TRADING_SETTINGS, replayBook, type BacktestPoint, type BacktestSeries, type ItemInfo } from "@fgl/engine";

const start = Date.UTC(2026, 10, 20, 6);
const H = 3_600_000;
const item = (id: number, name: string, extra: Partial<ItemInfo> = {}): ItemInfo => ({ id, name, category: "trade-goods", vendorSellPrice: 0, vendorBuyPrice: null, ...extra });

/** Hourly points for `hours` hours; `price(h)` gives the lowest buyout at hour h. */
function hourly(hours: number, price: (h: number) => number, qty = 200, listings = 20): BacktestPoint[] {
  return Array.from({ length: hours }, (_, h) => ({ observedAt: new Date(start + h * H), minUnitPrice: price(h), totalQuantity: qty, listingCount: listings }));
}
const opts = { settings: DEFAULT_TRADING_SETTINGS, budget: 10_000_00, everyHours: 24, holdDays: 3 };

describe("replayBook", () => {
  it("puts one average listing at the lowest price and the rest at the typical price", () => {
    const book = replayBook({ observedAt: new Date(start), minUnitPrice: 50, totalQuantity: 200, listingCount: 20 }, 100);
    expect(book).toEqual([
      { unitPrice: 50, quantity: 10 },
      { unitPrice: 100, quantity: 190 },
    ]);
    expect(replayBook({ observedAt: new Date(start), minUnitPrice: 50, totalQuantity: 0 }, 100)).toEqual([]);
  });
});

describe("backtestDeals", () => {
  it("counts a dip that recovers as a sold trade with real profit", () => {
    // Steady at 1g, a dip to 50s on day 3 (hour 50), back to 1g two hours later.
    const s: BacktestSeries = { item: item(1, "Iron Bar"), points: hourly(24 * 8, (h) => (h === 48 ? 5000 : 10_000)) };
    const r = backtestDeals([s], { ...opts, everyHours: 1 });
    const trades = r.trades.filter((t) => t.itemId === 1);
    expect(trades).toHaveLength(1);
    const t = trades[0]!;
    expect(t.at.getTime()).toBe(start + 48 * H);
    expect(t.outcome).toBe("sold");
    expect(t.hoursToSell).toBe(1);
    expect(t.quantity).toBe(10);
    expect(t.cost).toBe(50_000);
    // List at 99s 99c: 10 × 9999 = 99,990, minus 5% cut (5,000) minus 2% allowance (2s each, rounded up) minus cost.
    expect(t.profit).toBe(99_990 - 5_000 - 2_000 - 50_000);
    expect(r.summary.hitRate).toBe(1);
    expect(r.summary.profit).toBe(t.profit);
    expect(r.byConfidence[t.confidence].sold).toBe(1);
  });

  it("counts a dip that keeps falling as unsold and sells it off at the last price", () => {
    // 1g for two days, then 50s and never recovers.
    const s: BacktestSeries = { item: item(2, "Falling Ore"), points: hourly(24 * 8, (h) => (h < 48 ? 10_000 : h === 48 ? 5000 : 4000)) };
    const r = backtestDeals([s], { ...opts, everyHours: 1 });
    const t = r.trades[0]!;
    expect(t.outcome).toBe("unsold");
    expect(t.hoursToSell).toBeNull();
    expect(t.profit!).toBeLessThan(0);
    expect(r.summary.hitRate).toBe(0);
  });

  it("leaves recent unsold buys open instead of guessing", () => {
    const s: BacktestSeries = { item: item(3, "Late Dip"), points: hourly(24 * 3, (h) => (h === 71 ? 5000 : 10_000)) };
    const r = backtestDeals([s], { ...opts, everyHours: 1 });
    expect(r.trades[0]!.outcome).toBe("open");
    expect(r.summary.open).toBe(1);
    expect(r.summary.hitRate).toBeNull();
  });

  it("never looks ahead: a run sees only earlier hours", () => {
    // Price jumps to 2g from hour 30. At hour 30 the history median is still 1g, so 2g is not a dip.
    const s: BacktestSeries = { item: item(4, "Jumper"), points: hourly(24 * 4, (h) => (h < 30 ? 10_000 : 20_000)) };
    const r = backtestDeals([s], { ...opts, everyHours: 1 });
    expect(r.trades).toHaveLength(0);
  });

  it("explains when there is not enough history", () => {
    expect(backtestDeals([], opts).note).toMatch(/No price history/);
    const r = backtestDeals([{ item: item(5, "New"), points: hourly(10, () => 100) }], opts);
    expect(r.runs).toBe(0);
    expect(r.note).toMatch(/Only 9 hours of prices stored/);
  });

  it("replays once a day by default and skips quest items", () => {
    const quest = { item: item(6, "Quest Thing", { category: "quest" }), points: hourly(24 * 6, (h) => (h % 24 === 0 && h > 0 ? 1000 : 10_000)) };
    const r = backtestDeals([quest], opts);
    expect(r.runs).toBe(5);
    expect(r.emptyRuns).toBe(5);
    expect(r.trades).toHaveLength(0);
  });
});
