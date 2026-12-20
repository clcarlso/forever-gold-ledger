import { summarize, type RobustSummary } from "./stats";
import type { BookLevel, Confidence, PricePoint } from "./types";
import { buyoutLevels } from "./quote";

/** A provider's robust summary for an item (e.g. AHledger 7-day median and sales estimate). */
export interface MarketReference {
  typicalPrice: number;
  typicalSupply?: number | null;
  /** Estimated units sold per day (an estimate, not confirmed trades). */
  soldPerDay?: number | null;
  /** Human label for responses, e.g. "AHledger 7-day median". */
  source: string;
  /** Every fresh source's typical price for the item (including this one), to check they agree. */
  sources?: { source: string; typicalPrice: number; soldPerDay?: number | null }[];
}

export interface ItemMarketView {
  history: RobustSummary;
  /** Median of historical lowest buyouts (robust "typical" sale price). */
  typicalPrice: number | null;
  /** Median listed supply over history. */
  typicalSupply: number | null;
  currentLowest: number | null;
  currentSupply: number;
  confidence: Confidence;
  soldPerDay: number | null;
  /** Where typicalPrice came from. */
  typicalSource: string;
  notes: string[];
}

/**
 * Explainable view of an item's market: robust historical price and supply
 * plus the current book. No numeric sale probability is inferred.
 */
export function viewItemMarket(book: readonly BookLevel[], history: readonly PricePoint[], reference?: MarketReference | null): ItemMarketView {
  const prices = history.map((p) => p.minUnitPrice).filter((p) => p > 0);
  const supplies = history.map((p) => p.totalQuantity);
  const h = summarize(prices);
  const s = summarize(supplies);
  const levels = buyoutLevels(book);
  const currentSupply = levels.reduce((n, l) => n + l.quantity, 0);
  const notes: string[] = [];
  let confidence: Confidence;
  if (h.samples >= 12 && (h.dispersion ?? 1) <= 0.15 && currentSupply > 0) confidence = "high";
  else if (h.samples >= 3 || reference) confidence = "medium";
  else confidence = "low";
  if (h.samples < 3 && !reference) notes.push(`Only ${h.samples} historical observation(s); history is inconclusive.`);
  if ((h.dispersion ?? 0) > 0.15) notes.push("Prices have been volatile.");
  if (currentSupply === 0) notes.push("Nothing is listed right now.");
  return {
    history: h,
    // A provider reference is preferred: it reflects more scans than our stored history.
    typicalPrice: reference?.typicalPrice ?? h.median,
    typicalSupply: reference?.typicalSupply ?? s.median,
    soldPerDay: reference?.soldPerDay ?? null,
    typicalSource: reference ? reference.source : `median of ${h.samples} stored observation(s)`,
    currentLowest: levels[0]?.unitPrice ?? null,
    currentSupply,
    confidence,
    notes,
  };
}

export const CONFIDENCE_WEIGHT: Record<Confidence, number> = { high: 1, medium: 0.7, low: 0.4 };
