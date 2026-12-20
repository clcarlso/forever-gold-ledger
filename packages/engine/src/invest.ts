import { formatMoney, mulDivCeil, mulDivFloor } from "@fgl/core";
import type { CraftOpportunity } from "./crafts";
import { affordable, type Deal } from "./deals";
import type { Freshness } from "./freshness";
import { quoteBuy } from "./quote";
import { speedTip, trustTip } from "./tips";
import { ahCut } from "./pricing";
import type { TradingSettings } from "./settings";
import type { BookLevel } from "./types";

export type Bucket = "crafting" | "liquid-materials" | "consumables" | "flips";

/** PRD 5.3: of 12g investable, ~4g crafting, 3g liquid materials, 3g consumables, 2g flips. */
export const BUCKET_WEIGHTS: Record<Bucket, number> = { crafting: 4, "liquid-materials": 3, consumables: 3, flips: 2 };
const WEIGHT_TOTAL = 12;

export interface Allocation {
  bucket: Bucket;
  kind: "deal" | "craft";
  label: string;
  itemOrRecipeId: number;
  quantity: number;
  capital: number;
  expectedProfit: number;
  reason: string;
}

export interface InvestmentPlan {
  actionable: boolean;
  explanation: string;
  cash: number;
  reserve: number;
  investable: number;
  budget: number;
  positionCap: number;
  bucketCaps: Record<Bucket, number>;
  allocations: Allocation[];
  allocated: number;
  unallocated: number;
  expectedProfit: number;
  noTrade: boolean;
}

export function bucketFor(deal: Pick<Deal, "kind" | "category">): Bucket {
  if (deal.kind === "vendor") return "flips";
  if (deal.category === "trade-goods") return "liquid-materials";
  if (deal.category === "consumable") return "consumables";
  return "flips";
}

/** Expected profit of buying `qty` units of a deal for `cost` copper. */
export function dealProfitFor(deal: Deal, qty: number, cost: number, ahCutBps: number): number {
  if (deal.kind === "vendor") return deal.targetUnitPrice * qty - cost;
  const gross = deal.targetUnitPrice * qty;
  const allowancePerUnit = deal.buyQuantity > 0 ? deal.expenseAllowance / deal.buyQuantity : 0;
  return gross - ahCut(gross, ahCutBps) - allowancePerUnit * qty - cost;
}

export function planCaps(cash: number, settings: TradingSettings, requestedBudget?: number) {
  const reserve = mulDivCeil(Math.max(0, cash), settings.reserveBps, 10_000);
  const investable = Math.max(0, cash - reserve);
  const budget = Math.max(0, Math.min(requestedBudget ?? investable, investable));
  const positionCap = mulDivFloor(investable, settings.positionCapBps, 10_000);
  const bucketCaps = Object.fromEntries(
    (Object.keys(BUCKET_WEIGHTS) as Bucket[]).map((b) => [b, mulDivFloor(budget, BUCKET_WEIGHTS[b], WEIGHT_TOTAL)]),
  ) as Record<Bucket, number>;
  if (settings.craftBudget !== null) bucketCaps.crafting = Math.min(budget, settings.craftBudget);
  return { reserve, investable, budget, positionCap, bucketCaps };
}

/**
 * Build a constrained shopping plan: keep the reserve, cap each position,
 * respect bucket limits and the time horizon, and say "no trade" when nothing qualifies.
 */
export function planInvestment(args: {
  cash: number;
  settings: TradingSettings;
  freshness: Freshness;
  deals: Deal[];
  crafts: CraftOpportunity[];
  books: (itemId: number) => BookLevel[];
  requestedBudget?: number;
  horizonHours?: number;
}): InvestmentPlan {
  const { cash, settings, freshness } = args;
  const caps = planCaps(cash, settings, args.requestedBudget);
  const base = { cash, ...caps, allocations: [] as Allocation[], allocated: 0, unallocated: caps.budget, expectedProfit: 0 };
  if (!freshness.actionable) {
    return { ...base, actionable: false, noTrade: true, explanation: freshness.explanation };
  }
  const horizonDays = (args.horizonHours ?? 48) / 24;
  const remaining = { ...caps.bucketCaps };
  let budgetLeft = caps.budget;
  const allocations: Allocation[] = [];

  // Positions draw on the same order books, so track units already planned per
  // item and price each new position from where the previous one left off.
  const consumed = new Map<number, number>();
  const segmentCost = (itemId: number, qty: number): number | null => {
    const book = args.books(itemId);
    const start = consumed.get(itemId) ?? 0;
    const end = quoteBuy(book, start + qty);
    if (end.filled < start + qty) return null;
    const before = start > 0 ? quoteBuy(book, start).totalCost : 0;
    return end.totalCost - before;
  };

  type Candidate = { score: number; apply: () => void };
  const candidates: Candidate[] = [];

  for (const deal of args.deals) {
    if (deal.expectedDays > horizonDays) continue;
    candidates.push({
      score: deal.score,
      apply: () => {
        const bucket = bucketFor(deal);
        const limit = Math.min(remaining[bucket], caps.positionCap, budgetLeft);
        const book = args.books(deal.itemId);
        const already = consumed.get(deal.itemId) ?? 0;
        let qty = 0;
        let cost = 0;
        if (deal.kind === "vendor" || already === 0) {
          qty = affordable(book, deal.buyQuantity, deal.maxUnitPrice, limit);
          cost = qty > 0 ? quoteBuy(book, qty, { maxUnitPrice: deal.maxUnitPrice }).totalCost : 0;
        } else {
          // Another position already took the cheapest units; buy only what is still under the cap.
          const underCap = quoteBuy(book, Math.max(1, deal.buyQuantity + already), { maxUnitPrice: deal.maxUnitPrice }).filled - already;
          for (let n = Math.min(deal.buyQuantity, underCap); n > 0; n--) {
            const c = segmentCost(deal.itemId, n);
            if (c !== null && c <= limit) {
              qty = n;
              cost = c;
              break;
            }
          }
        }
        if (qty <= 0) return;
        consumed.set(deal.itemId, already + qty);
        const q = { totalCost: cost };
        const profit = dealProfitFor(deal, qty, q.totalCost, settings.ahCutBps);
        remaining[bucket] -= q.totalCost;
        budgetLeft -= q.totalCost;
        allocations.push({
          bucket,
          kind: "deal",
          label: `${deal.kind === "vendor" ? "Vendor flip" : "Buy"} ${qty} × ${deal.itemName}, at most ${formatMoney(deal.maxUnitPrice)} each`,
          itemOrRecipeId: deal.itemId,
          quantity: qty,
          capital: q.totalCost,
          expectedProfit: profit,
          reason: `${deal.kind === "vendor" ? "Sure thing" : `${speedTip(deal.expectedDays).text}, ${trustTip(deal.confidence).text.toLowerCase()}`}. ${deal.reasons[0] ?? ""}${qty < deal.buyQuantity ? ` Reduced from ${deal.buyQuantity} to fit the ${bucket} limit or 25% position cap.` : ""}`,
        });
      },
    });
  }

  for (const craft of args.crafts) {
    const craftProfit = craft.expectedProfit;
    // score is 0 when the output fails the resale check (quest item, disagreeing sources, too slow).
    if (craftProfit === null || craftProfit <= 0 || !craft.executable || craft.score <= 0) continue;
    candidates.push({
      score: craft.score,
      apply: () => {
        const limit = Math.min(remaining.crafting, caps.positionCap, budgetLeft);
        // Re-price auction materials from where earlier positions left the book.
        let outlay = 0;
        for (const m of craft.materials) {
          if (m.toBuy === 0) continue;
          if (m.source !== "auction") {
            outlay += m.cashCost;
            continue;
          }
          const c = segmentCost(m.itemId, m.toBuy);
          if (c === null) return;
          outlay += c;
        }
        if (outlay > limit) return;
        for (const m of craft.materials) if (m.source === "auction" && m.toBuy > 0) consumed.set(m.itemId, (consumed.get(m.itemId) ?? 0) + m.toBuy);
        const adjustedProfit = craftProfit - (outlay - craft.cashOutlay);
        if (adjustedProfit <= 0) return;
        remaining.crafting -= outlay;
        budgetLeft -= outlay;
        allocations.push({
          bucket: "crafting",
          kind: "craft",
          label: `Craft ${craft.crafts}× ${craft.recipeName}`,
          itemOrRecipeId: craft.recipeId,
          quantity: craft.crafts,
          capital: outlay,
          expectedProfit: adjustedProfit,
          reason: `${craft.status === "known" ? "Known recipe" : "Eligible (unverified)"}; ${trustTip(craft.confidence).text.toLowerCase()}; ${craft.competition.units} competing unit(s) listed.`,
        });
      },
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  for (const c of candidates) {
    if (budgetLeft <= 0) break;
    c.apply();
  }
  const allocated = allocations.reduce((n, a) => n + a.capital, 0);
  const expectedProfit = allocations.reduce((n, a) => n + a.expectedProfit, 0);
  const noTrade = allocations.length === 0;
  return {
    ...base,
    actionable: true,
    allocations,
    allocated,
    unallocated: caps.budget - allocated,
    expectedProfit,
    noTrade,
    explanation: noTrade
      ? "No opportunity qualifies within your limits right now. The recommendation is to hold cash."
      : `Allocated ${allocations.length} position(s); unallocated budget stays as cash.`,
  };
}
