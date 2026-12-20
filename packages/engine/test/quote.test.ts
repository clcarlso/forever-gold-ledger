import { describe, expect, it } from "vitest";
import { MarketMismatchError, lowestAskAfter, quoteBuy, type BookLevel } from "@fgl/engine";

const copperBarBook: BookLevel[] = [
  { unitPrice: 160, quantity: 40 },
  { unitPrice: 90, quantity: 1 },
  { unitPrice: 135, quantity: 12 },
  { unitPrice: 148, quantity: 30 },
  { unitPrice: 140, quantity: 20 },
  { unitPrice: null, quantity: 50 }, // bid-only
];

describe("book-walking quotes", () => {
  it("prices 55 units by walking the book", () => {
    const q = quoteBuy(copperBarBook, 55);
    expect(q.filled).toBe(55);
    expect(q.totalCost).toBe(1 * 90 + 12 * 135 + 20 * 140 + 22 * 148); // 7766c = 77s 66c
    expect(q.totalCost).toBe(7_766);
    expect(q.marginalUnitPrice).toBe(148);
    expect(q.lowestUnitPrice).toBe(90);
    expect(q.fills).toEqual([
      { unitPrice: 90, quantity: 1 },
      { unitPrice: 135, quantity: 12 },
      { unitPrice: 140, quantity: 20 },
      { unitPrice: 148, quantity: 22 },
    ]);
  });

  it("does not let a single cheap unit set the bulk cost", () => {
    const q = quoteBuy(copperBarBook, 55);
    expect(q.totalCost).toBeGreaterThan(55 * 90);
    expect(q.averageUnitPrice).toBe(Math.ceil(7_766 / 55));
  });

  it("excludes bid-only listings and reports shortfall instead of inventing supply", () => {
    const q = quoteBuy(copperBarBook, 200);
    expect(q.availableQuantity).toBe(103);
    expect(q.filled).toBe(103);
    expect(q.shortfall).toBe(97);
    expect(q.listingCount).toBe(5);
  });

  it("stops at a max unit price", () => {
    const q = quoteBuy(copperBarBook, 55, { maxUnitPrice: 140 });
    expect(q.filled).toBe(33);
    expect(q.totalCost).toBe(90 + 12 * 135 + 20 * 140);
  });

  it("refuses to mix markets", () => {
    const mixed: BookLevel[] = [
      { unitPrice: 100, quantity: 1, marketKey: "us-normal-horde" },
      { unitPrice: 100, quantity: 1, marketKey: "us-normal-alliance" },
    ];
    expect(() => quoteBuy(mixed, 1)).toThrow(MarketMismatchError);
    expect(() => quoteBuy([{ unitPrice: 1, quantity: 1, marketKey: "us-hardcore-horde" }], 1, { marketKey: "us-normal-horde" })).toThrow(MarketMismatchError);
  });

  it("finds the next competing ask after a purchase", () => {
    expect(lowestAskAfter(copperBarBook, 13)).toBe(140);
    expect(lowestAskAfter(copperBarBook, 14)).toBe(140);
    expect(lowestAskAfter(copperBarBook, 103)).toBeNull();
  });
});
