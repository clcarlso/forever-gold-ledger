import { describe, expect, it } from "vitest";
import { couldHaveExpired, estimateSales, liquidity, salesBars, summarizeSales, type SalesListing, type SalesPoint } from "@fgl/engine";

const L = (auctionId: string, itemId: number, unitPrice: number | null, quantity: number, timeLeft = "VERY_LONG"): SalesListing => ({ auctionId, itemId, unitPrice, quantity, timeLeft });

describe("estimateSales", () => {
  it("counts vanished listings that could not have expired, and shrunken stacks", () => {
    const prev = [L("a", 1, 100, 20), L("b", 1, 110, 5), L("c", 1, 120, 7, "SHORT"), L("d", 2, 500, 1, "LONG"), L("e", 2, 600, 1), L("f", 3, null, 1)];
    const curr = [L("a", 1, 100, 12), L("e", 2, 600, 1), L("x", 1, 90, 3)];
    const r = estimateSales(prev, curr, 60);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const one = r.items.get(1)!;
    expect(one.soldQuantity).toBe(8 + 5); // 8 bought from a, all of b
    expect(one.soldCopper).toBe(8 * 100 + 5 * 110);
    expect(one.expiredQuantity).toBe(7); // c was SHORT: may have run out
    expect(r.items.get(2)!.soldQuantity).toBe(1); // d had 2+ hours left
    expect(r.items.has(3)).toBe(false); // bid-only never counts
  });

  it("does not count pricier commodity listings that vanished while a cheaper one stayed", () => {
    const prev = [L("a", 1, 100, 20), L("b", 1, 150, 5), L("c", 1, 90, 4)];
    const curr = [L("a", 1, 100, 20)];
    const r = estimateSales(prev, curr, 60, () => true);
    if (!r.ok) throw new Error(r.reason);
    expect(r.items.get(1)).toMatchObject({ soldQuantity: 4, pulledQuantity: 5 });
    // Gear is picked by hand, so the same rule does not apply.
    const g = estimateSales(prev, curr, 60, () => false);
    if (!g.ok) throw new Error(g.reason);
    expect(g.items.get(1)).toMatchObject({ soldQuantity: 9, pulledQuantity: 0 });
  });

  it("skips gaps that are too long and snapshots whose ids do not carry over", () => {
    expect(estimateSales([L("a", 1, 1, 1)], [L("a", 1, 1, 1)], 400).ok).toBe(false);
    const prev = Array.from({ length: 10 }, (_, i) => L(`p${i}`, 1, 10, 1));
    const curr = Array.from({ length: 10 }, (_, i) => L(`n${i}`, 1, 10, 1));
    expect(estimateSales(prev, curr, 60)).toMatchObject({ ok: false });
  });

  it("knows which time-left buckets can run out in an hour", () => {
    expect(couldHaveExpired("SHORT", 60)).toBe(true);
    expect(couldHaveExpired("MEDIUM", 60)).toBe(true);
    expect(couldHaveExpired("LONG", 60)).toBe(false);
    expect(couldHaveExpired("LONG", 150)).toBe(true);
    expect(couldHaveExpired(undefined, 60)).toBe(true);
  });
});

describe("summarizeSales", () => {
  const until = new Date("2026-12-20T12:00:00Z");
  const hourly = (hours: number, sold: (h: number) => number): SalesPoint[] =>
    Array.from({ length: hours }, (_, i) => ({ observedAt: new Date(until.getTime() - i * 3_600_000), intervalMinutes: 60, soldQuantity: sold(i), soldCopper: sold(i) * 100 }));

  it("gives units per day, the last day's change and daily bars", () => {
    // 2 an hour for the last day, 1 an hour the six days before.
    const s = summarizeSales(hourly(7 * 24, (i) => (i < 24 ? 2 : 1)), until, 7);
    expect(s.perDay24h).toBeCloseTo(48);
    expect(s.perDay).toBeCloseTo((48 + 6 * 24) / 7);
    expect(s.changeBps).toBe(10_000);
    expect(s.avgSalePrice).toBe(100);
    expect(s.daily).toHaveLength(7);
    expect(s.daily[6]).toBeCloseTo(48);
    expect(salesBars(s.daily)).toBe("▅▅▅▅▅▅█");
  });

  it("waits for a few hours of comparisons before giving a rate", () => {
    const s = summarizeSales(hourly(3, () => 5), until, 7);
    expect(s.perDay).toBeNull();
    expect(s.coveredHours).toBe(3);
    expect(s.changeBps).toBeNull();
  });
});

describe("liquidity", () => {
  it("scores turnover and says how long your units take", () => {
    const fast = liquidity(240, 100, 20)!;
    expect(fast.label).toBe("Sells fast");
    expect(fast.frontDays).toBeCloseTo(20 / 240);
    expect(fast.behindDays).toBeCloseTo(0.5);
    expect(liquidity(10, 100, 5)!.label).toBe("Slow"); // 10 days of supply
    expect(liquidity(0.2, 1, 1)!.label).toBe("Very slow"); // under one a day
    expect(liquidity(0, 50, 1)).toMatchObject({ score: 0, frontDays: null });
    expect(liquidity(null, 50, 1)).toBeNull();
  });
});
