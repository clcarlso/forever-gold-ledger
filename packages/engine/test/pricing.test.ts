import { describe, expect, it } from "vitest";
import { ahCut, expenseAllowance, maxBuyPrice, netSale } from "@fgl/engine";
import { formatMoney, parseMoney } from "@fgl/core";

describe("fees and max buy price", () => {
  it("applies the 5% AH cut, rounded up", () => {
    expect(ahCut(10_000)).toBe(500);
    expect(netSale(10_000)).toBe(9_500);
    expect(ahCut(1)).toBe(1);
    expect(ahCut(199)).toBe(10);
    expect(ahCut(10_000, 0)).toBe(0);
  });

  it("reproduces the PRD worked example: 1g target, 5% fee, 2s allowance, 25% ROI = 74s 40c", () => {
    const target = parseMoney("1g");
    const result = maxBuyPrice({ netSalePerUnit: netSale(target), allowancePerUnit: parseMoney("2s"), targetRoiBps: 2500 });
    expect(result).toBe(7_440);
    expect(formatMoney(result)).toBe("74s 40c");
    // The default 2% allowance gives the same 2s on a 1g sale.
    expect(expenseAllowance(target, 200)).toBe(200);
  });

  it("never returns a negative cap", () => {
    expect(maxBuyPrice({ netSalePerUnit: 100, allowancePerUnit: 200, targetRoiBps: 2500 })).toBe(0);
  });
});
