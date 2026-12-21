import { ahCut, expenseAllowance, maxBuyPrice, lowestAskAfter, type DepthAnalysis, type Indicators, type Liquidity, type PriceSignals, type PriceTrend, type Quote, type SalesSummary, type BookLevel } from "@fgl/engine";
import type { Tone } from "./card";
import { cid } from "./ids";
import type { Control } from "./render";

/**
 * Treating an item like a stock: the tabs under /price and the buy-o-meter
 * that sums up the signals. Each tab is one picture (item-pages.ts).
 */

export type StockTab = "chart" | "signals" | "depth" | "plan";
export const STOCK_TABS: StockTab[] = ["chart", "signals", "depth", "plan"];
const TAB_CODE: Record<StockTab, string> = { chart: "c", signals: "s", depth: "d", plan: "t" };
export const TAB_BY_CODE: Record<string, StockTab> = { c: "chart", s: "signals", d: "depth", t: "plan" };
const TAB_EMOJI: Record<StockTab, string> = { chart: "📈", signals: "📊", depth: "📚", plan: "🧮" };
export const TAB_TITLE: Record<StockTab, string> = { chart: "Chart", signals: "Signals", depth: "Order book depth", plan: "Trade plan" };
const TAB_BUTTON: Record<StockTab, string> = { chart: "Chart", signals: "Signals", depth: "Depth", plan: "Plan" };

/** The tab row: 🖼️ summary, 📈 chart, 📊 signals, 📚 depth, 🧮 plan. The open one is highlighted. */
export function tabRow(itemId: number, qty: number, open: StockTab | "summary"): Control[] {
  return [
    { kind: "button", id: cid("pr", itemId, qty), label: "Summary", emoji: "🖼️", style: open === "summary" ? "primary" : "secondary" },
    ...STOCK_TABS.map((t): Control => ({ kind: "button", id: cid("it", TAB_CODE[t], itemId, qty), label: TAB_BUTTON[t], emoji: TAB_EMOJI[t], style: open === t ? "primary" : "secondary" })),
  ];
}

export interface MeterReason {
  text: string;
  tone: Tone;
}

/**
 * A -100 (sell) to +100 (buy) score from the signals a trader would look at,
 * with the reasons that moved it most. A guide for a buyer, not a promise.
 */
export function buyMeter(x: {
  trend: PriceTrend | null;
  ind: Indicators | null;
  signals: PriceSignals | null;
  analysis: DepthAnalysis | null;
  liq: Liquidity | null;
}): { score: number; reasons: MeterReason[] } {
  const parts: { v: number; text: string }[] = [];
  const t = x.trend;
  if (t && t.vsMedianBps !== null && t.verdict !== "unknown") {
    const p = Math.round(t.vsMedianBps / 100);
    const v = Math.max(-35, Math.min(35, -p * 1.2));
    if (Math.abs(p) >= 3) parts.push({ v, text: p < 0 ? `${-p}% under its normal price` : `${p}% over its normal price` });
  }
  const zone = x.ind?.rsiZone;
  if (zone === "oversold") parts.push({ v: 20, text: `RSI ${Math.round(x.ind!.rsi!)}: oversold, often bounces` });
  else if (zone === "overbought") parts.push({ v: -20, text: `RSI ${Math.round(x.ind!.rsi!)}: overbought, often cools` });
  else if (zone === "low") parts.push({ v: 6, text: `RSI ${Math.round(x.ind!.rsi!)}: leaning weak` });
  else if (zone === "high") parts.push({ v: -6, text: `RSI ${Math.round(x.ind!.rsi!)}: leaning strong` });
  const band = x.ind?.bandPosition;
  if (band !== null && band !== undefined) {
    if (band < 0.2) parts.push({ v: 10, text: "At the cheap edge of its normal band" });
    else if (band > 0.8) parts.push({ v: -10, text: "At the pricey edge of its normal band" });
  }
  const sig = x.signals?.signal;
  if (sig === "buy-dip") parts.push({ v: 20, text: "Under its usual floor and steadying" });
  else if (sig === "falling") parts.push({ v: -8, text: "Still falling: waiting may get it cheaper" });
  else if (sig === "sell-high") parts.push({ v: -25, text: "Over its usual ceiling: better to sell" });
  if (x.ind?.trend === "up") parts.push({ v: 5, text: "Averages trending up" });
  else if (x.ind?.trend === "down") parts.push({ v: -5, text: "Averages trending down" });
  const s = x.analysis?.spread;
  if (s?.label === "wide") parts.push({ v: 6, text: "Wide spread: room to flip" });
  else if (s?.label === "tight") parts.push({ v: -10, text: "Tight spread: little left after the AH cut" });
  if (x.analysis?.competition.level === "high") parts.push({ v: -6, text: "Crowded: many sellers near the cheapest" });
  if (x.liq) {
    if (x.liq.label === "Sells fast") parts.push({ v: 5, text: "Sells fast" });
    else if (x.liq.label === "Very slow") parts.push({ v: -12, text: "Very slow to sell" });
    else if (x.liq.label === "Slow") parts.push({ v: -6, text: "Slow to sell" });
  }
  const score = Math.round(Math.max(-100, Math.min(100, parts.reduce((n, p) => n + p.v, 0))));
  const reasons = parts
    .sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
    .map((p) => ({ text: p.text, tone: (p.v > 0 ? "good" : p.v < 0 ? "bad" : "neutral") as Tone }));
  if (!reasons.length) reasons.push({ text: "Not enough history yet to judge", tone: "watch" });
  return { score, reasons };
}

/** Suggested list price and the cap worth paying, as /deals works them out. */
export function plan(x: { book: BookLevel[]; quote: Quote; typical: number | null; qty: number; settings: { ahCutBps: number; expenseAllowanceBps: number; targetRoiBps: number }; marketKey?: string }) {
  if (x.typical === null || x.quote.filled === 0) return { listAt: null, maxBuy: null, allowance: 0 };
  const next = lowestAskAfter(x.book, x.quote.filled);
  const listAt = Math.max(1, Math.min(x.typical, next !== null ? next - 1 : x.typical));
  const allowance = expenseAllowance(listAt, x.settings.expenseAllowanceBps);
  const maxBuy = maxBuyPrice({ netSalePerUnit: listAt - ahCut(listAt, x.settings.ahCutBps), allowancePerUnit: allowance, targetRoiBps: x.settings.targetRoiBps });
  return { listAt, maxBuy, allowance };
}

export type { SalesSummary };
