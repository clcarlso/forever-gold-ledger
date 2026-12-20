import type { Freshness } from "./freshness";
import { ahCut, expenseAllowance, roiBps } from "./pricing";
import { quoteBuy } from "./quote";
import { resaleCheck } from "./deals";
import type { TradingSettings } from "./settings";
import type { BookLevel, Confidence, ItemInfo, PricePoint } from "./types";
import { CONFIDENCE_WEIGHT, viewItemMarket, type MarketReference } from "./valuation";

export interface RecipeInfo {
  id: number;
  name: string;
  profession: string;
  skillRequired: number;
  outputItemId: number;
  /** Units produced per craft (minimum yield). */
  outputQuantity: number;
  materials: { itemId: number; quantity: number }[];
}

export interface CharacterSkills {
  professions: Record<string, number>;
  knownRecipeIds: number[];
}

export interface MarketLookup {
  item(id: number): ItemInfo | undefined;
  book(id: number): BookLevel[];
  history(id: number): PricePoint[];
  /** Optional provider summary (e.g. AHledger 7-day median). */
  reference?(id: number): MarketReference | null;
}

export interface MaterialLine {
  itemId: number;
  itemName: string;
  needed: number;
  fromStock: number;
  toBuy: number;
  /** Units the book (or a vendor) can actually supply of toBuy. */
  buyable: number;
  source: "auction" | "vendor" | "stock" | "unavailable";
  cashCost: number;
  /** Net value of the owned units if sold instead (opportunity cost). */
  stockOpportunityCost: number;
}

export interface CraftOpportunity {
  recipeId: number;
  recipeName: string;
  profession: string;
  skillRequired: number;
  status: "known" | "eligible-unverified";
  crafts: number;
  outputItemId: number;
  outputName: string;
  outputQuantity: number;
  targetUnitPrice: number | null;
  materials: MaterialLine[];
  cashOutlay: number;
  stockOpportunityCost: number;
  economicCost: number;
  expectedNetProceeds: number;
  expectedProfit: number | null;
  roiBps: number | null;
  competition: { listings: number; units: number };
  confidence: Confidence;
  executable: boolean;
  score: number;
  notes: string[];
}

export interface CraftsResult {
  actionable: boolean;
  explanation: string;
  opportunities: CraftOpportunity[];
}

function netUnitValue(itemId: number, m: MarketLookup, settings: TradingSettings): number {
  const view = viewItemMarket(m.book(itemId), m.history(itemId), m.reference?.(itemId));
  const p = view.typicalPrice ?? view.currentLowest ?? 0;
  return p - ahCut(p, settings.ahCutBps);
}

export function evaluateRecipe(args: {
  recipe: RecipeInfo;
  crafts: number;
  character: CharacterSkills;
  holdings: Map<number, number>;
  market: MarketLookup;
  settings: TradingSettings;
}): CraftOpportunity {
  const { recipe, crafts, character, holdings, market, settings } = args;
  const notes: string[] = [];
  const materials: MaterialLine[] = recipe.materials.map((mat) => {
    const info = market.item(mat.itemId);
    const needed = mat.quantity * crafts;
    const owned = holdings.get(mat.itemId) ?? 0;
    const fromStock = Math.min(owned, needed);
    const toBuy = needed - fromStock;
    const stockOpportunityCost = fromStock * netUnitValue(mat.itemId, market, settings);
    if (toBuy === 0) {
      return { itemId: mat.itemId, itemName: info?.name ?? `#${mat.itemId}`, needed, fromStock, toBuy, buyable: 0, source: "stock", cashCost: 0, stockOpportunityCost };
    }
    const auction = quoteBuy(market.book(mat.itemId), toBuy);
    const vendorPrice = info?.vendorBuyPrice ?? null;
    const vendorCost = vendorPrice !== null ? vendorPrice * toBuy : null;
    if (vendorCost !== null && (auction.filled < toBuy || vendorCost <= auction.totalCost)) {
      return { itemId: mat.itemId, itemName: info?.name ?? `#${mat.itemId}`, needed, fromStock, toBuy, buyable: toBuy, source: "vendor", cashCost: vendorCost, stockOpportunityCost };
    }
    if (auction.filled < toBuy) notes.push(`Only ${auction.filled} of ${toBuy} ${info?.name ?? mat.itemId} are listed.`);
    return {
      itemId: mat.itemId,
      itemName: info?.name ?? `#${mat.itemId}`,
      needed,
      fromStock,
      toBuy,
      buyable: auction.filled,
      source: auction.filled > 0 ? "auction" : "unavailable",
      cashCost: auction.totalCost,
      stockOpportunityCost,
    };
  });
  const executable = materials.every((m) => m.toBuy === 0 || m.buyable === m.toBuy);
  const cashOutlay = materials.reduce((n, m) => n + m.cashCost, 0);
  const stockOpportunityCost = materials.reduce((n, m) => n + m.stockOpportunityCost, 0);
  const outputInfo = market.item(recipe.outputItemId);
  const outBook = market.book(recipe.outputItemId);
  const outView = viewItemMarket(outBook, market.history(recipe.outputItemId), market.reference?.(recipe.outputItemId));
  // List at the typical price, undercutting the current lowest competitor if it is lower.
  const candidates = [outView.typicalPrice, outView.currentLowest !== null ? outView.currentLowest - 1 : null].filter(
    (v): v is number => v !== null && v > 0,
  );
  const target = candidates.length ? Math.min(...candidates) : null;
  const outputQuantity = recipe.outputQuantity * crafts;
  let expectedNetProceeds = 0;
  let expectedProfit: number | null = null;
  if (target !== null) {
    const gross = target * outputQuantity;
    expectedNetProceeds = gross - ahCut(gross, settings.ahCutBps) - expenseAllowance(target, settings.expenseAllowanceBps) * outputQuantity;
    expectedProfit = expectedNetProceeds - cashOutlay - stockOpportunityCost;
  } else {
    notes.push("No price evidence for the crafted item.");
  }
  if (stockOpportunityCost > 0) {
    notes.push("Owned materials are counted at what they would sell for, so profit is the gain over selling them instead.");
  }
  const economicCost = cashOutlay + stockOpportunityCost;
  const known = character.knownRecipeIds.includes(recipe.id);
  if (!known) notes.push("Recipe not confirmed as learned; skill level looks eligible.");
  notes.push(...outView.notes.map((n) => `Output: ${n}`));
  // The same resale evidence /deals needs: no quest items, agreeing sources, real sales. (The
  // below-typical rule is about buying, so the current lowest listing is not passed.)
  const outRef = market.reference?.(recipe.outputItemId);
  const unsellable = target !== null && outputInfo ? resaleCheck(outputInfo, outView.typicalPrice ?? target, null, outView.soldPerDay, outRef) : null;
  if (unsellable) notes.push(`Output not recommended: ${unsellable}.`);
  const days = Math.max(0.25, outputQuantity / Math.max(1, Math.floor((outView.typicalSupply ?? 0) / 4)));
  const score =
    expectedProfit !== null && expectedProfit > 0 && executable && !unsellable
      ? ((expectedProfit / Math.max(1, cashOutlay + stockOpportunityCost)) / Math.min(14, days)) * CONFIDENCE_WEIGHT[outView.confidence] * (known ? 1 : 0.8)
      : 0;
  return {
    recipeId: recipe.id,
    recipeName: recipe.name,
    profession: recipe.profession,
    skillRequired: recipe.skillRequired,
    status: known ? "known" : "eligible-unverified",
    crafts,
    outputItemId: recipe.outputItemId,
    outputName: outputInfo?.name ?? `#${recipe.outputItemId}`,
    outputQuantity,
    targetUnitPrice: target,
    materials,
    cashOutlay,
    stockOpportunityCost,
    economicCost,
    expectedNetProceeds,
    expectedProfit,
    roiBps: expectedProfit === null ? null : roiBps(expectedProfit, economicCost),
    competition: { listings: outBook.filter((l) => l.unitPrice !== null).length, units: outView.currentSupply },
    confidence: outView.confidence,
    executable,
    score,
    notes,
  };
}

/** Crafting opportunities the character's skills allow, best first. */
export function findCraftOpportunities(args: {
  recipes: RecipeInfo[];
  character: CharacterSkills;
  holdings: Map<number, number>;
  market: MarketLookup;
  settings: TradingSettings;
  freshness: Freshness;
  profession?: string;
  crafts?: number;
  limit?: number;
}): CraftsResult {
  if (!args.freshness.actionable) {
    return { actionable: false, explanation: args.freshness.explanation, opportunities: [] };
  }
  const eligible = args.recipes.filter((r) => {
    if (args.profession && r.profession !== args.profession) return false;
    const skill = args.character.professions[r.profession];
    return skill !== undefined && skill >= r.skillRequired;
  });
  const opportunities = eligible
    .map((recipe) =>
      evaluateRecipe({ recipe, crafts: args.crafts ?? 1, character: args.character, holdings: args.holdings, market: args.market, settings: args.settings }),
    )
    .filter((o) => o.expectedProfit !== null && o.expectedProfit > 0 && o.executable)
    .sort((a, b) => b.score - a.score || (b.expectedProfit ?? 0) - (a.expectedProfit ?? 0))
    .slice(0, args.limit ?? 10);
  return {
    actionable: true,
    explanation: opportunities.length
      ? `${opportunities.length} profitable craft(s) from ${eligible.length} eligible recipe(s).`
      : `None of the ${eligible.length} eligible recipes is profitable at current prices.`,
    opportunities,
  };
}
