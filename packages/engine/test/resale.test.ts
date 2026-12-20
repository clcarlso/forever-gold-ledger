import { describe, expect, it } from "vitest";
import { findDeals, resaleCheck, DEFAULT_TRADING_SETTINGS, type DealInput, type MarketReference } from "../src";

const fresh = { status: "fresh", actionable: true, explanation: "fresh", ageMinutes: 20 } as never;
const ref = (typical: number, soldPerDay: number | null, sources: [string, number][]): MarketReference => ({
  typicalPrice: typical,
  soldPerDay,
  source: `${sources[0]![0]} 7-day median`,
  sources: sources.map(([source, typicalPrice]) => ({ source, typicalPrice })),
});

describe("resale check (deals and invest)", () => {
  it("never suggests quest items or keys", () => {
    expect(resaleCheck({ category: "quest" }, 10_000, 1, 5, null)).toMatch(/quest/);
  });

  it("rejects an item whose sources disagree by more than 3x (real case: a writ at 44s vs 17c)", () => {
    const r = resaleCheck({ category: "consumable" }, 4424, 6, 5.8, ref(4424, 5.8, [["AHledger", 4424], ["Umbral Market", 17]]));
    expect(r).toMatch(/sources disagree.*AHledger 44s 24c.*Umbral Market 17c/);
  });

  it("rejects items that sell less than once every two days", () => {
    expect(resaleCheck({ category: "gear" }, 5000, 3000, 0.3, ref(5000, 0.3, [["AHledger", 5000], ["Umbral Market", 4800]]))).toMatch(/too slowly/);
  });

  it("needs sales and a second agreeing source before trusting a listing far below the typical price", () => {
    // One source only: not enough.
    expect(resaleCheck({ category: "trade-goods" }, 1000, 100, 50, ref(1000, 50, [["AHledger", 1000]]))).toMatch(/far below/);
    // No reference at all (history only): not enough.
    expect(resaleCheck({ category: "trade-goods" }, 1000, 100, null, null)).toMatch(/far below/);
    // Two agreeing sources and real sales: allowed.
    expect(resaleCheck({ category: "trade-goods" }, 1000, 100, 50, ref(1000, 50, [["AHledger", 1000], ["Umbral Market", 900]]))).toBeNull();
  });

  it("treats a lone asking price with no sales reported as no evidence (real case: 50g Brass Knuckles)", () => {
    expect(resaleCheck({ category: "gear" }, 500_000, null, null, ref(500_000, null, [["Umbral Market", 500_000]]))).toMatch(/only one source/);
    // Sales reported by any source count.
    const r = ref(500_000, null, [["Umbral Market", 500_000]]);
    r.sources![0]!.soldPerDay = 3;
    expect(resaleCheck({ category: "gear" }, 500_000, null, null, r)).toBeNull();
  });

  it("rejects a lone high estimate with no sales (real case: Rough Leather Boots at a 10g 62s AHPrice true value)", () => {
    expect(resaleCheck({ category: "gear" }, 106_200, 2_000, null, ref(106_200, null, [["AHPrice", 106_200]]))).toMatch(/only one source/);
  });

  it("leaves ordinary discounts alone", () => {
    expect(resaleCheck({ category: "trade-goods" }, 200, 160, null, null)).toBeNull();
    expect(resaleCheck({ category: "trade-goods" }, 200, 160, 3000, ref(200, 3000, [["AHledger", 186], ["Umbral Market", 211]]))).toBeNull();
  });

  it("drops the dump listing from /deals and says why", () => {
    const input: DealInput = {
      item: { id: 264160, name: "Craftsman's Writ: Soul Pouch", category: "consumable", vendorSellPrice: 0, vendorBuyPrice: null },
      book: [{ unitPrice: 1, quantity: 28 }, { unitPrice: 4424, quantity: 5 }],
      history: [],
      reference: ref(4424, 5.8, [["AHledger", 4424], ["Umbral Market", 17]]),
    };
    const r = findDeals({ inputs: [input], settings: DEFAULT_TRADING_SETTINGS, budget: 1_000_000, freshness: fresh });
    expect(r.deals).toHaveLength(0);
    expect(r.rejected[0]).toMatchObject({ itemName: "Craftsman's Writ: Soul Pouch", reason: expect.stringMatching(/sources disagree/) });
  });
});
