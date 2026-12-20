import { describe, expect, it } from "vitest";
import { analyzeDepth, competition, findDeals, marketDepth, spread, wallAfter, DEFAULT_TRADING_SETTINGS, type BookLevel, type DealInput, type PricePoint } from "../src";

const lvl = (unitPrice: number, quantity: number, auctionId?: string): BookLevel => ({ unitPrice, quantity, auctionId });
const fresh = { status: "fresh", actionable: true, explanation: "fresh", ageMinutes: 20 } as never;

describe("market depth", () => {
  it("groups listings by price, keeps cumulative units and skips bid-only listings", () => {
    const d = marketDepth([lvl(120, 5), lvl(100, 2), lvl(100, 3), { unitPrice: null, quantity: 50 }, lvl(130, 1)]);
    expect(d.levels.map((l) => [l.unitPrice, l.quantity, l.listings, l.cumulative])).toEqual([
      [100, 5, 2, 5],
      [120, 5, 1, 10],
      [130, 1, 1, 11],
    ]);
    expect(d.totalUnits).toBe(11);
    expect(d.totalListings).toBe(4);
    expect(d.lowest).toBe(100);
  });

  it("counts units within 5%, 10% and 25% of the cheapest price", () => {
    const d = marketDepth([lvl(100, 2), lvl(105, 3), lvl(110, 4), lvl(125, 5), lvl(200, 9)]);
    expect(d.bands).toEqual([
      { pct: 5, upTo: 105, units: 5 },
      { pct: 10, upTo: 110, units: 9 },
      { pct: 25, upTo: 125, units: 14 },
    ]);
  });

  it("marks a big stack as a wall, but not ordinary levels", () => {
    const d = marketDepth([lvl(100, 4), lvl(102, 5), lvl(104, 60), lvl(110, 6), lvl(120, 3)]);
    expect(d.walls.map((w) => w.unitPrice)).toEqual([104]);
    expect(marketDepth([lvl(100, 5), lvl(101, 6), lvl(102, 7)]).walls).toEqual([]);
    // Two prices: the bigger side is a wall when it dwarfs the other.
    expect(marketDepth([lvl(100, 2), lvl(150, 40)]).walls.map((w) => w.unitPrice)).toEqual([150]);
    // Small stacks never count, however lopsided.
    expect(marketDepth([lvl(100, 1), lvl(150, 6)]).walls).toEqual([]);
  });

  it("finds the wall still left after buying from the bottom", () => {
    const d = marketDepth([lvl(100, 4), lvl(102, 5), lvl(104, 60), lvl(110, 6)]);
    expect(wallAfter(d, 9, 120)).toEqual({ unitPrice: 104, quantity: 60 });
    expect(wallAfter(d, 9, 103)).toBeNull();
    expect(wallAfter(d, 60, 120)).toBeNull(); // only 9 of the wall left
  });
});

describe("spread", () => {
  it("compares the cheapest listing with the typical price", () => {
    const d = marketDepth([lvl(80, 1), lvl(90, 1)]);
    expect(spread(d, 100)).toMatchObject({ gap: 20, gapBps: 2000, label: "wide", nextPrice: 90, nextGapBps: 1250 });
    expect(spread(d, 90)!.label).toBe("some room");
    expect(spread(d, 84)!.label).toBe("tight");
    expect(spread(d, 70)).toMatchObject({ gap: -10, label: "above typical" });
    expect(spread(d, null)).toBeNull();
    expect(spread(marketDepth([]), 100)).toBeNull();
  });
});

describe("competition", () => {
  it("is quiet with few listings near the cheapest", () => {
    const c = competition([lvl(100, 5, "a"), lvl(150, 5, "b")]);
    expect(c).toMatchObject({ level: "low", nearFloorListings: 1, undercuts: null, newListings: null });
  });

  it("is crowded when many listings sit within 5% of the cheapest", () => {
    const book = Array.from({ length: 9 }, (_, i) => lvl(100 + (i % 3), 1, `a${i}`));
    expect(competition(book).level).toBe("high");
  });

  it("counts new listings since the previous scan priced under its cheapest as undercuts", () => {
    const prev = [lvl(100, 5, "a"), lvl(120, 5, "b")];
    const now = [lvl(95, 2, "c"), lvl(99, 1, "d"), lvl(100, 5, "a"), lvl(130, 1, "e")];
    const c = competition(now, prev);
    expect(c.newListings).toBe(3);
    expect(c.undercuts).toBe(2);
    expect(c.level).toBe("medium");
  });

  it("spots an undercut ladder (prices stepping down by tiny amounts)", () => {
    const c = competition([lvl(10_000, 1), lvl(10_099, 1), lvl(10_199, 1), lvl(10_299, 1), lvl(20_000, 1)]);
    expect(c.undercutLadder).toBe(true);
    expect(c.level).toBe("medium");
  });

  it("analyzeDepth bundles depth, spread and competition", () => {
    const a = analyzeDepth([lvl(80, 3), lvl(100, 40)], 100);
    expect(a.depth.walls.map((w) => w.unitPrice)).toEqual([100]);
    expect(a.spread!.label).toBe("wide");
    expect(a.competition.level).toBe("low");
  });
});

describe("deals use depth and competition", () => {
  const item = { id: 1, name: "Thing", category: "trade-goods" as const, vendorSellPrice: 0, vendorBuyPrice: null };
  const history: PricePoint[] = Array.from({ length: 24 }, (_, i) => ({ observedAt: new Date(Date.UTC(2026, 11, 19, i)), minUnitPrice: 10_000, totalQuantity: 200 }));
  const run = (book: BookLevel[], previousBook?: BookLevel[]) => {
    const input: DealInput = { item, book, history, previousBook };
    return findDeals({ inputs: [input], settings: DEFAULT_TRADING_SETTINGS, budget: 10_000_000, freshness: fresh }).deals[0]!;
  };

  it("scores a crowded market lower than a quiet one with the same profit", () => {
    const quiet = run([lvl(5_000, 5, "a"), lvl(12_000, 5, "z")]);
    const crowdedBook = [lvl(5_000, 5, "a"), ...Array.from({ length: 4 }, (_, i) => lvl(5_000 + i, 1, `n${i}`)), lvl(12_000, 5, "z")];
    const crowded = run(crowdedBook, [lvl(6_000, 5, "old"), lvl(12_000, 5, "z")]);
    expect(quiet.market!.competition).toBe("low");
    expect(crowded.market!.competition).toBe("high");
    expect(crowded.reasons.join(" ")).toMatch(/Crowded market.*undercut/);
    const perGold = (d: typeof quiet) => d.score / (d.expectedProfit / d.totalCost);
    expect(perGold(crowded)).toBeLessThan(perGold(quiet));
  });

  it("notes a wall just above the list price", () => {
    const d = run([lvl(5_000, 5, "a"), lvl(10_500, 80, "w")]);
    expect(d.market!.wall).toEqual({ unitPrice: 10_500, quantity: 80 });
    expect(d.reasons.join(" ")).toMatch(/wall of 80/);
    expect(d.market!.spreadBps).toBe(5000);
  });
});
