import { mulDivCeil, mulDivFloor, assertCopper } from "@fgl/core";

/** Standard faction auction house cut: 5%. Expressed in basis points. */
export const DEFAULT_AH_CUT_BPS = 500;
export const BPS = 10_000;

/** Auction house cut on a gross sale, rounded up (conservative). */
export function ahCut(grossCopper: number, cutBps: number = DEFAULT_AH_CUT_BPS): number {
  assertCopper(grossCopper, "gross");
  return mulDivCeil(grossCopper, cutBps, BPS);
}

/** Gross sale minus the AH cut. */
export function netSale(grossCopper: number, cutBps: number = DEFAULT_AH_CUT_BPS): number {
  return grossCopper - ahCut(grossCopper, cutBps);
}

/**
 * Max unit buy price = floor((net sale price per unit − expense allowance) ÷ (1 + target ROI)).
 * PRD example: 1g target, 5% fee, 2s allowance, 25% ROI → (95s − 2s) ÷ 1.25 = 74s 40c.
 */
export function maxBuyPrice(args: { netSalePerUnit: number; allowancePerUnit: number; targetRoiBps: number }): number {
  const { netSalePerUnit, allowancePerUnit, targetRoiBps } = args;
  const numerator = netSalePerUnit - allowancePerUnit;
  if (numerator <= 0) return 0;
  return Math.max(0, mulDivFloor(numerator, BPS, BPS + targetRoiBps));
}

/** Expense allowance per unit as a share of the gross sale price (default 2%, which is 2s on 1g). */
export function expenseAllowance(grossPerUnit: number, allowanceBps: number): number {
  return mulDivCeil(grossPerUnit, allowanceBps, BPS);
}

/** ROI in basis points, or null when cost is not positive. */
export function roiBps(profit: number, cost: number): number | null {
  if (cost <= 0) return null;
  return mulDivFloor(profit, BPS, cost);
}

export function formatBps(bps: number | null): string {
  if (bps === null) return "n/a";
  return `${(bps / 100).toFixed(1)}%`;
}
