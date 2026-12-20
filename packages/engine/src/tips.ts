import type { Confidence } from "./types";

/**
 * Plain-language tips that stand in for percentages and confidence labels in
 * replies. The exact numbers (buy-at caps, list prices, profit) stay as they are;
 * these only describe how fast, how sure and how big a deal is.
 */
export interface Tip {
  icon: string;
  text: string;
}

/** How quickly the units should sell, from a heuristic days-to-sell estimate. */
export function speedTip(days: number): Tip {
  if (days < 1) return { icon: "⚡", text: "Sells fast" };
  if (days <= 2.5) return { icon: "🙂", text: "Sells in a day or two" };
  if (days <= 5) return { icon: "⏳", text: "Takes a few days" };
  return { icon: "🐢", text: "Slow seller" };
}

/** How much to trust the price the deal is built on. */
export function trustTip(confidence: Confidence): Tip {
  if (confidence === "high") return { icon: "✅", text: "Safe bet" };
  if (confidence === "medium") return { icon: "👍", text: "Decent bet" };
  return { icon: "⚠️", text: "Risky: little price history" };
}

/** How the profit compares with what you spend (return on cost, in basis points). */
export function markupTip(roiBps: number | null): Tip | null {
  if (roiBps === null) return null;
  if (roiBps >= 10_000) return { icon: "🚀", text: "more than doubles your gold" };
  if (roiBps >= 5_000) return { icon: "💪", text: "big markup" };
  if (roiBps >= 2_000) return { icon: "👌", text: "good markup" };
  return { icon: "🤏", text: "thin margin" };
}

