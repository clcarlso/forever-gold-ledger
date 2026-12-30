import { describe, expect, it } from "vitest";
import {
  assessFreshness,
  DEFAULT_TRADING_SETTINGS,
  findCraftOpportunities,
  findDeals,
  findVendorFlips,
  planCaps,
  planInvestment,
  type BookLevel,
  type DealInput,
  type ItemInfo,
  type MarketLookup,
  type PricePoint,
  type RecipeInfo,
} from "@fgl/engine";

const now = new Date("2026-12-20T12:00:00Z");
const fresh = assessFreshness({ observedAt: new Date(now.getTime() - 20 * 60_000), now });
const stale = assessFreshness({ observedAt: new Date(now.getTime() - 3 * 3600_000), now });

function history(price: number, supply: number, n = 24): PricePoint[] {
  return Array.from({ length: n }, (_, i) => ({ observedAt: new Date(now.getTime() - (i + 1) * 3600_000), minUnitPrice: price, totalQuantity: supply }));
}
const item = (id: number, name: string, extra: Partial<ItemInfo> = {}): ItemInfo => ({ id, name, category: "trade-goods", vendorSellPrice: 0, vendorBuyPrice: null, ...extra });

const ironBook: BookLevel[] = [
  { unitPrice: 300, quantity: 8 },
  { unitPrice: 305, quantity: 6 },
  { unitPrice: 415, quantity: 30 },
  { unitPrice: 430, quantity: 50 },
];
const iron: DealInput = { item: item(3575, "Iron Bar"), book: ironBook, history: history(420, 120) };

describe("freshness", () => {
  it("classifies fresh, stale, missing and unavailable", () => {
    expect(fresh.status).toBe("fresh");
    expect(fresh.actionable).toBe(true);
    expect(stale.status).toBe("stale");
    expect(stale.actionable).toBe(false);
    expect(assessFreshness({ observedAt: null, now }).status).toBe("missing");
    expect(assessFreshness({ observedAt: null, now, providerAvailable: false, providerError: "503" }).status).toBe("unavailable");
  });
});

describe("deals", () => {
  it("buys whole cheap levels and undercuts the next competitor", () => {
    const r = findDeals({ inputs: [iron], settings: DEFAULT_TRADING_SETTINGS, budget: 100_000, freshness: fresh });
    expect(r.actionable).toBe(true);
    const d = r.deals[0]!;
    expect(d.buyQuantity).toBe(14);
    expect(d.totalCost).toBe(8 * 300 + 6 * 305);
    expect(d.targetUnitPrice).toBe(414);
    expect(d.maxUnitPrice).toBeGreaterThanOrEqual(305);
    // net 414*14 = 5796 - 290 fee - 126 allowance - 4230 cost
    expect(d.expectedProfit).toBe(5_796 - 290 - 14 * 9 - 4_230);
    expect(d.confidence).toBe("high");
  });

  it("blocks buy signals on stale data and explains why", () => {
    const r = findDeals({ inputs: [iron], settings: DEFAULT_TRADING_SETTINGS, budget: 100_000, freshness: stale });
    expect(r.actionable).toBe(false);
    expect(r.deals).toHaveLength(0);
    expect(r.explanation).toMatch(/stale|old/);
  });

  it("rejects negative margins and recommends holding cash", () => {
    const pricey: DealInput = { item: item(1, "Pricey"), book: [{ unitPrice: 500, quantity: 10 }], history: history(420, 100) };
    const r = findDeals({ inputs: [pricey], settings: DEFAULT_TRADING_SETTINGS, budget: 100_000, freshness: fresh });
    expect(r.deals).toHaveLength(0);
    expect(r.explanation).toMatch(/Holding cash/);
    expect(r.rejected[0]?.itemName).toBe("Pricey");
  });

  it("finds listings below the vendor price", () => {
    const linen: DealInput = { item: item(2589, "Linen Cloth", { vendorSellPrice: 13 }), book: [{ unitPrice: 8, quantity: 40 }, { unitPrice: 30, quantity: 100 }], history: history(35, 600) };
    const r = findDeals({ inputs: [linen], settings: DEFAULT_TRADING_SETTINGS, budget: 100_000, freshness: fresh });
    expect(r.deals[0]).toMatchObject({ kind: "vendor", buyQuantity: 40, totalCost: 320, expectedProfit: 40 * 13 - 320 });
  });

  it("ranks vendor flips by total profit, within the budget, and only below the vendor price", () => {
    const inputs: DealInput[] = [
      { item: item(1, "Tiny"), book: [{ unitPrice: 1, quantity: 5 }], history: [] }, // vendor price unknown
      { item: item(2, "Cloth", { vendorSellPrice: 13 }), book: [{ unitPrice: 8, quantity: 40 }, { unitPrice: 13, quantity: 100 }], history: [] },
      { item: item(3, "Sword", { vendorSellPrice: 5_000 }), book: [{ unitPrice: 4_000, quantity: 1 }, { unitPrice: 4_900, quantity: 1 }], history: [] },
      { item: item(4, "At vendor price", { vendorSellPrice: 50 }), book: [{ unitPrice: 50, quantity: 9 }], history: [] },
    ];
    const all = findVendorFlips({ inputs, budget: null, freshness: fresh });
    expect(all.deals.map((d) => [d.itemName, d.buyQuantity, d.expectedProfit, d.maxUnitPrice])).toEqual([["Sword", 2, 1_100, 4_999], ["Cloth", 40, 200, 12]]);
    const small = findVendorFlips({ inputs, budget: 4_000, freshness: fresh });
    expect(small.deals[0]).toMatchObject({ itemName: "Sword", buyQuantity: 1, totalCost: 4_000 });
    expect(findVendorFlips({ inputs, budget: null, freshness: fresh, minProfit: 500 }).deals).toHaveLength(1);
    const pennies: DealInput = { item: item(5, "Belt", { vendorSellPrice: 9_716 }), book: [{ unitPrice: 9_711, quantity: 1 }], history: [] };
    expect(findVendorFlips({ inputs: [pennies], budget: null, freshness: fresh }).deals).toHaveLength(0);
    const classic = { ...inputs[2]!, item: { ...inputs[2]!.item, vendorPriceUnconfirmed: true } };
    expect(findVendorFlips({ inputs: [classic], budget: null, freshness: fresh }).deals[0]!.confidence).toBe("medium");
    expect(findVendorFlips({ inputs, budget: null, freshness: stale })).toMatchObject({ actionable: false, deals: [] });
  });

  it("favours a smaller position when history is weak", () => {
    const weak: DealInput = { ...iron, history: history(420, 120, 2) };
    const strong = findDeals({ inputs: [iron], settings: DEFAULT_TRADING_SETTINGS, budget: 100_000, freshness: fresh }).deals[0]!;
    const r = findDeals({ inputs: [weak], settings: DEFAULT_TRADING_SETTINGS, budget: 100_000, freshness: fresh });
    const d = r.deals[0];
    if (d) {
      expect(d.confidence).toBe("low");
      expect(d.buyQuantity).toBeLessThanOrEqual(strong.buyQuantity);
    }
  });

  it("respects the budget", () => {
    const r = findDeals({ inputs: [iron], settings: DEFAULT_TRADING_SETTINGS, budget: 2_500, freshness: fresh });
    for (const d of r.deals) expect(d.totalCost).toBeLessThanOrEqual(2_500);
  });
});

describe("crafting opportunities", () => {
  const items = new Map<number, ItemInfo>([
    [10, item(10, "Bar")],
    [11, item(11, "Flux", { vendorBuyPrice: 100 })],
    [20, item(20, "Sword", { category: "gear" })],
  ]);
  const books = new Map<number, BookLevel[]>([
    [10, [{ unitPrice: 200, quantity: 50 }]],
    [11, []],
    [20, [{ unitPrice: 5_000, quantity: 1 }]],
  ]);
  const hist = new Map<number, PricePoint[]>([
    [10, history(210, 100)],
    [20, history(4_800, 8)],
  ]);
  const market: MarketLookup = { item: (id) => items.get(id), book: (id) => books.get(id) ?? [], history: (id) => hist.get(id) ?? [] };
  const sword: RecipeInfo = { id: 1, name: "Sword", profession: "blacksmithing", skillRequired: 100, outputItemId: 20, outputQuantity: 1, materials: [{ itemId: 10, quantity: 10 }, { itemId: 11, quantity: 1 }] };
  const hard: RecipeInfo = { ...sword, id: 2, name: "Hard Sword", skillRequired: 200 };

  it("filters by skill, marks unverified recipes, uses vendor materials and owned stock", () => {
    const r = findCraftOpportunities({
      recipes: [sword, hard],
      character: { professions: { blacksmithing: 150 }, knownRecipeIds: [] },
      holdings: new Map([[10, 4]]),
      market,
      settings: DEFAULT_TRADING_SETTINGS,
      freshness: fresh,
    });
    expect(r.opportunities).toHaveLength(1);
    const o = r.opportunities[0]!;
    expect(o.recipeId).toBe(1);
    expect(o.status).toBe("eligible-unverified");
    const bar = o.materials.find((m) => m.itemId === 10)!;
    expect(bar).toMatchObject({ needed: 10, fromStock: 4, toBuy: 6, cashCost: 1_200 });
    expect(bar.stockOpportunityCost).toBe(4 * (210 - 11));
    expect(o.materials.find((m) => m.itemId === 11)).toMatchObject({ source: "vendor", cashCost: 100 });
    expect(o.targetUnitPrice).toBe(4_800);
  });

  it("returns nothing actionable on stale data", () => {
    const r = findCraftOpportunities({ recipes: [sword], character: { professions: { blacksmithing: 150 }, knownRecipeIds: [1] }, holdings: new Map(), market, settings: DEFAULT_TRADING_SETTINGS, freshness: stale });
    expect(r.actionable).toBe(false);
    expect(r.opportunities).toHaveLength(0);
  });
});

describe("investment plan", () => {
  it("keeps a 20% reserve and splits a 15g wallet 4g/3g/3g/2g with a 25% position cap", () => {
    const caps = planCaps(150_000, DEFAULT_TRADING_SETTINGS);
    expect(caps.reserve).toBe(30_000);
    expect(caps.investable).toBe(120_000);
    expect(caps.bucketCaps).toEqual({ crafting: 40_000, "liquid-materials": 30_000, consumables: 30_000, flips: 20_000 });
    expect(caps.positionCap).toBe(30_000);
  });

  it("caps a requested budget at investable cash", () => {
    expect(planCaps(150_000, DEFAULT_TRADING_SETTINGS, 500_000).budget).toBe(120_000);
    expect(planCaps(150_000, DEFAULT_TRADING_SETTINGS, 50_000).budget).toBe(50_000);
  });

  it("says no trade when nothing qualifies", () => {
    const plan = planInvestment({ cash: 150_000, settings: DEFAULT_TRADING_SETTINGS, freshness: fresh, deals: [], crafts: [], books: () => [] });
    expect(plan.noTrade).toBe(true);
    expect(plan.explanation).toMatch(/hold cash/);
    expect(plan.unallocated).toBe(120_000);
  });

  it("allocates within bucket and position limits", () => {
    const deals = findDeals({ inputs: [iron], settings: DEFAULT_TRADING_SETTINGS, budget: 120_000, freshness: fresh }).deals;
    const plan = planInvestment({ cash: 150_000, settings: DEFAULT_TRADING_SETTINGS, freshness: fresh, deals, crafts: [], books: () => ironBook });
    expect(plan.allocations).toHaveLength(1);
    expect(plan.allocations[0]!.bucket).toBe("liquid-materials");
    expect(plan.allocated).toBeLessThanOrEqual(30_000);
    expect(plan.reserve).toBe(30_000);
    // A tiny wallet trims the position to fit.
    const small = planInvestment({ cash: 6_000, settings: DEFAULT_TRADING_SETTINGS, freshness: fresh, deals, crafts: [], books: () => ironBook });
    for (const a of small.allocations) expect(a.capital).toBeLessThanOrEqual(small.positionCap);
  });

  it("refuses to plan on stale data", () => {
    const plan = planInvestment({ cash: 150_000, settings: DEFAULT_TRADING_SETTINGS, freshness: stale, deals: [], crafts: [], books: () => [] });
    expect(plan.actionable).toBe(false);
    expect(plan.noTrade).toBe(true);
  });
});
