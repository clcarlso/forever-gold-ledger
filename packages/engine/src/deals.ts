import type { Freshness } from "./freshness";
import { ahCut, expenseAllowance, maxBuyPrice, roiBps } from "./pricing";
import { buyoutLevels, lowestAskAfter, quoteBuy, type Quote } from "./quote";
import type { TradingSettings } from "./settings";
import type { BookLevel, Confidence, ItemCategory, ItemInfo, PricePoint } from "./types";
import { CONFIDENCE_WEIGHT, viewItemMarket, type MarketReference } from "./valuation";
import { analyzeDepth, COMPETITION_WEIGHT, wallAfter, type CompetitionLevel } from "./depth";
import { formatMoney, mulDivFloor } from "@fgl/core";

export interface DealInput {
  item: ItemInfo;
  book: BookLevel[];
  history: PricePoint[];
  /** Units the player already holds (listed or not); reduces how many more to buy. */
  heldQuantity?: number;
  /** Optional provider summary (fresher typical price and sales estimate). */
  reference?: MarketReference | null;
  /** The same item's book from the scan before, to count undercuts. Optional. */
  previousBook?: BookLevel[] | null;
}

export interface Deal {
  kind: "flip" | "vendor";
  itemId: number;
  itemName: string;
  category: ItemCategory;
  buyQuantity: number;
  totalCost: number;
  averageUnitCost: number;
  /** Highest unit price worth paying (cap). */
  maxUnitPrice: number;
  /** Suggested listing price per unit (or vendor price for vendor flips). */
  targetUnitPrice: number;
  expectedNetProceeds: number;
  expenseAllowance: number;
  expectedProfit: number;
  roiBps: number | null;
  /** Heuristic days to sell, not a sale probability. */
  expectedDays: number;
  confidence: Confidence;
  score: number;
  reasons: string[];
  fills: Quote["fills"];
  evidence: { samples: number; typicalPrice: number | null; low: number | null; high: number | null; currentSupply: number; typicalSupply: number | null };
  /** Order-book read for flips: spread vs typical, crowding, and any wall above the list price. */
  market?: { spreadBps: number | null; competition: CompetitionLevel; wall: { unitPrice: number; quantity: number } | null };
}

export interface DealsResult {
  actionable: boolean;
  explanation: string;
  deals: Deal[];
  rejected: { itemName: string; reason: string }[];
}

/**
 * Heuristic days to sell `qty` units. Uses a provider's estimated sales per day
 * when available, otherwise a quarter of typical listed supply. Not a probability.
 */
export function estimateDaysToSell(qty: number, typicalSupply: number | null, soldPerDay: number | null = null): number {
  const perDay = soldPerDay !== null && soldPerDay > 0 ? soldPerDay : Math.max(1, Math.floor((typicalSupply ?? 0) / 4));
  return Math.min(14, Math.max(0.25, qty / perDay));
}

/** Vendor flips worth less than this in total (1s) are not worth the walk: most are a few copper. */
export const MIN_VENDOR_PROFIT = 100;

function vendorDeal(input: DealInput, budget: number, minProfit = MIN_VENDOR_PROFIT): Deal | null {
  const { item, book } = input;
  if (item.vendorSellPrice <= 0) return null;
  const total = buyoutLevels(book).reduce((n, l) => n + l.quantity, 0);
  if (total === 0) return null;
  const q = quoteBuy(book, total, { maxUnitPrice: item.vendorSellPrice - 1 });
  if (q.filled === 0) return null;
  const qty = affordable(book, q.filled, item.vendorSellPrice - 1, budget);
  if (qty === 0) return null;
  const fill = quoteBuy(book, qty, { maxUnitPrice: item.vendorSellPrice - 1 });
  const proceeds = fill.filled * item.vendorSellPrice;
  const profit = proceeds - fill.totalCost;
  if (profit < minProfit) return null;
  const unconfirmed = item.vendorPriceUnconfirmed === true;
  return {
    kind: "vendor",
    itemId: item.id,
    itemName: item.name,
    category: item.category,
    buyQuantity: fill.filled,
    totalCost: fill.totalCost,
    averageUnitCost: fill.averageUnitPrice!,
    maxUnitPrice: item.vendorSellPrice - 1,
    targetUnitPrice: item.vendorSellPrice,
    expectedNetProceeds: proceeds,
    expenseAllowance: 0,
    expectedProfit: profit,
    roiBps: roiBps(profit, fill.totalCost),
    expectedDays: 0.25,
    confidence: unconfirmed ? "medium" : "high",
    score: (profit / Math.max(1, fill.totalCost)) / 0.25,
    reasons: [`Listed below the ${formatMoney(item.vendorSellPrice)} vendor price; selling to a vendor needs no auction or fee.`, ...(unconfirmed ? ["The vendor price is from Classic; check it in game."] : [])],
    fills: fill.fills,
    evidence: { samples: 0, typicalPrice: null, low: null, high: null, currentSupply: q.availableQuantity, typicalSupply: null },
  };
}

/** Largest quantity ≤ maxQty whose book cost (at or below maxUnitPrice) fits the budget. */
export function affordable(book: readonly BookLevel[], maxQty: number, maxUnitPrice: number, budget: number): number {
  if (maxQty <= 0 || budget <= 0) return 0;
  let lo = 0;
  let hi = maxQty;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const q = quoteBuy(book, mid, { maxUnitPrice });
    if (q.filled === mid && q.totalCost <= budget) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Sources whose typical prices differ by more than this factor are treated as disagreeing. */
export const MAX_SOURCE_PRICE_RATIO = 3;
/** A lowest listing under this share of the typical price is an outlier that needs sales evidence. */
export const OUTLIER_SHARE = 0.25;
/** Fewer estimated sales per day than this is too slow to resell. */
export const MIN_SOLD_PER_DAY = 0.5;

/**
 * Why an item should not be suggested for resale, or null when it may be.
 * 1. Quest items and keys are bought for a quest, not resold.
 * 2. When two sources disagree on the typical price by more than 3×, the
 *    "typical" price is not trustworthy (seen with listing-price medians of
 *    items that hardly sell, e.g. 44s vs 17c).
 * 3. A lowest listing under a quarter of the typical price is usually a dump of
 *    something that does not resell there; it needs both sales evidence and a
 *    second source that agrees on the price.
 * 4. Items estimated to sell less than once every two days are too slow.
 * 5. A price that only one source gives, with no source reporting sales, is
 *    just an asking price (seen: 50g Brass Knuckles, 4 listed, no sales).
 */
export function resaleCheck(
  item: Pick<ItemInfo, "category">,
  typicalPrice: number,
  currentLowest: number | null,
  soldPerDay: number | null,
  reference?: MarketReference | null,
): string | null {
  if (item.category === "quest") return "quest item or key: bought for a quest, not resold";
  const reported = (reference?.sources ?? []).map((s) => s.soldPerDay).filter((v): v is number => v !== null && v !== undefined);
  if (soldPerDay === null && reported.length) soldPerDay = Math.max(...reported);
  const prices = (reference?.sources ?? []).map((s) => s.typicalPrice).filter((p) => p > 0);
  const agreeing = prices.length >= 2 && Math.max(...prices) <= MAX_SOURCE_PRICE_RATIO * Math.min(...prices);
  if (prices.length >= 2 && !agreeing) {
    const list = (reference?.sources ?? []).map((s) => `${s.source} ${formatMoney(s.typicalPrice)}`).join(", ");
    return `sources disagree on the typical price (${list})`;
  }
  if (soldPerDay !== null && soldPerDay < MIN_SOLD_PER_DAY) return `sells too slowly (about ${soldPerDay.toFixed(2)} a day)`;
  if (reference && soldPerDay === null && prices.length < 2) return "only one source prices it and none reports sales";
  if (currentLowest !== null && currentLowest < typicalPrice * OUTLIER_SHARE) {
    const sales = soldPerDay !== null && soldPerDay >= 1;
    if (!sales || !agreeing) return "lowest listing is far below the typical price, without sales evidence and a second source that it resells there";
  }
  return null;
}

function flipDeal(input: DealInput, settings: TradingSettings, budget: number): { deal: Deal | null; reason?: string } {
  const { item, book, history } = input;
  const view = viewItemMarket(book, history, input.reference);
  if (view.typicalPrice === null) return { deal: null, reason: "no price history" };
  if (book.length === 0) return { deal: null, reason: "no order book depth from any provider" };
  if (view.currentSupply === 0) return { deal: null, reason: "nothing listed" };
  const liquidity = resaleCheck(item, view.typicalPrice, view.currentLowest, view.soldPerDay, input.reference);
  if (liquidity) return { deal: null, reason: liquidity };

  // Choose how many units to buy. Candidates are whole price levels (a partial
  // level leaves a competitor at the same price). For each candidate the listing
  // target is the typical price, undercutting whatever would still be listed;
  // every unit bought must be at or below the cap that target allows.
  const typical = view.typicalPrice;
  const levels = buyoutLevels(book);
  // Demand: estimated sales over two days when a provider gives them, else a share of typical supply.
  const demandCap =
    view.soldPerDay !== null && view.soldPerDay > 0
      ? Math.max(1, Math.floor(view.soldPerDay * 2))
      : Math.max(1, mulDivFloor(view.typicalSupply ?? view.currentSupply, settings.demandShareBps, 10_000));
  let maxQty = Math.min(view.currentSupply, demandCap) - (input.heldQuantity ?? 0);
  if (view.confidence === "low") maxQty = Math.floor(maxQty / 2);
  if (maxQty <= 0) return { deal: null, reason: "already holding enough for the estimated demand" };
  const ks = new Set<number>([maxQty]);
  let cum = 0;
  for (const l of levels) {
    cum += l.quantity;
    if (cum <= maxQty) ks.add(cum);
  }
  type Eval = { k: number; fill: Quote; target: number; cap: number; net: number; allowance: number; profit: number };
  let best: Eval | null = null;
  let lastReason = "no listing is cheap enough for the target return";
  for (const k of [...ks].sort((a, b) => a - b)) {
    const fill = quoteBuy(book, k);
    if (fill.filled < k) continue;
    if (fill.totalCost > budget) {
      lastReason = "not affordable within the budget";
      continue;
    }
    const next = lowestAskAfter(book, k);
    const target = Math.min(typical, next !== null ? next - 1 : typical);
    if (target <= 0) continue;
    const cap = maxBuyPrice({
      netSalePerUnit: target - ahCut(target, settings.ahCutBps),
      allowancePerUnit: expenseAllowance(target, settings.expenseAllowanceBps),
      targetRoiBps: settings.targetRoiBps,
    });
    if ((fill.marginalUnitPrice ?? Infinity) > cap) continue;
    const gross = k * target;
    const net = gross - ahCut(gross, settings.ahCutBps);
    const allowance = expenseAllowance(target, settings.expenseAllowanceBps) * k;
    const profit = net - allowance - fill.totalCost;
    if (profit <= 0) {
      lastReason = "expected margin is not positive";
      continue;
    }
    if (!best || profit > best.profit) best = { k, fill, target, cap, net, allowance, profit };
  }
  if (!best) return { deal: null, reason: lastReason };
  const { fill, target, cap, net, allowance, profit } = best;
  const qty = best.k;
  const days = estimateDaysToSell(fill.filled, view.typicalSupply, view.soldPerDay);
  const depth = analyzeDepth(book, typical, input.previousBook);
  const crowd = depth.competition;
  // A big stack within 10% above the list price is what you'd be selling against.
  const wall = wallAfter(depth.depth, qty, Math.floor((target * 110) / 100));
  const reasons = [
    `Typical price ${formatMoney(view.typicalPrice)} (${view.typicalSource}); list at ${formatMoney(target)} each.`,
    `Paying at most ${formatMoney(cap)} each keeps a ${settings.targetRoiBps / 100}% target return after the ${settings.ahCutBps / 100}% AH cut and a ${settings.expenseAllowanceBps / 100}% expense allowance.`,
    ...view.notes,
  ];
  if (crowd.level !== "low")
    reasons.push(
      `${crowd.level === "high" ? "Crowded" : "Busy"} market: ${crowd.nearFloorListings} listing(s) within 5% of the cheapest${crowd.undercuts ? `, ${crowd.undercuts} undercut(s) since the last scan` : ""}; expect to be undercut.`,
    );
  if (wall) reasons.push(`A wall of ${wall.quantity} sits at ${formatMoney(wall.unitPrice)}; you'd be selling against it.`);
  if (qty < view.currentSupply && qty === maxQty) reasons.push(`Quantity limited to ${qty} by estimated demand, holdings or data confidence.`);
  return {
    deal: {
      kind: "flip",
      itemId: item.id,
      itemName: item.name,
      category: item.category,
      buyQuantity: fill.filled,
      totalCost: fill.totalCost,
      averageUnitCost: fill.averageUnitPrice!,
      maxUnitPrice: cap,
      targetUnitPrice: target,
      expectedNetProceeds: net,
      expenseAllowance: allowance,
      expectedProfit: profit,
      roiBps: roiBps(profit, fill.totalCost),
      expectedDays: days,
      confidence: view.confidence,
      score: ((profit / Math.max(1, fill.totalCost)) / days) * CONFIDENCE_WEIGHT[view.confidence] * COMPETITION_WEIGHT[crowd.level],
      reasons,
      fills: fill.fills,
      evidence: {
        samples: view.history.samples,
        typicalPrice: view.typicalPrice,
        low: view.history.low,
        high: view.history.high,
        currentSupply: view.currentSupply,
        typicalSupply: view.typicalSupply,
      },
      market: { spreadBps: depth.spread?.gapBps ?? null, competition: crowd.level, wall },
    },
  };
}

/**
 * Only the items listed for less than a vendor pays, most total profit first.
 * There is no resale risk, so the per-item limit is the whole budget; pass
 * budget null when the player tracks no gold (everything under the vendor
 * price is counted). The budget applies to each item on its own.
 */
export function findVendorFlips(args: { inputs: DealInput[]; budget: number | null; freshness: Freshness; minProfit?: number; limit?: number }): { actionable: boolean; explanation: string; deals: Deal[]; found: number } {
  if (!args.freshness.actionable) return { actionable: false, explanation: args.freshness.explanation, deals: [], found: 0 };
  if (args.budget !== null && args.budget <= 0) return { actionable: true, explanation: "No budget available after the cash reserve.", deals: [], found: 0 };
  const all = args.inputs
    .map((i) => vendorDeal(i, args.budget ?? Number.MAX_SAFE_INTEGER, args.minProfit))
    .filter((d): d is Deal => d !== null)
    .sort((a, b) => b.expectedProfit - a.expectedProfit || a.totalCost - b.totalCost);
  return {
    actionable: true,
    explanation: all.length ? `${all.length} item(s) listed below the vendor price.` : "Nothing worth 1s or more is listed below its vendor price right now.",
    deals: all.slice(0, args.limit ?? 10),
    found: all.length,
  };
}

/**
 * Rank executable flips (auction resale) and vendor flips within a budget.
 * Stale or missing data returns no deals and an explanation.
 */
export function findDeals(args: {
  inputs: DealInput[];
  settings: TradingSettings;
  budget: number;
  freshness: Freshness;
  limit?: number;
}): DealsResult {
  const { inputs, settings, budget, freshness } = args;
  if (!freshness.actionable) {
    return { actionable: false, explanation: freshness.explanation, deals: [], rejected: [] };
  }
  if (budget <= 0) {
    return { actionable: true, explanation: "No budget available after the cash reserve.", deals: [], rejected: [] };
  }
  const deals: Deal[] = [];
  const rejected: DealsResult["rejected"] = [];
  for (const input of inputs) {
    const v = vendorDeal(input, budget);
    if (v) {
      deals.push(v);
      continue;
    }
    const { deal, reason } = flipDeal(input, settings, budget);
    if (deal) deals.push(deal);
    else if (reason) rejected.push({ itemName: input.item.name, reason });
  }
  deals.sort((a, b) => b.score - a.score || b.expectedProfit - a.expectedProfit);
  const limited = deals.slice(0, args.limit ?? 10);
  return {
    actionable: true,
    explanation: limited.length
      ? `${limited.length} qualified deal(s); each fits within ${formatMoney(budget)}.`
      : "No qualified deals right now. Holding cash is the recommendation.",
    deals: limited,
    rejected,
  };
}
