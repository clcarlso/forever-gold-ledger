import { ahCut, expenseAllowance } from "./pricing";
import { findDeals, type Deal } from "./deals";
import type { Freshness } from "./freshness";
import type { TradingSettings } from "./settings";
import { median } from "./stats";
import type { BookLevel, Confidence, ItemInfo, PricePoint } from "./types";

/** One stored hourly price for an item, with how many listings made up the supply. */
export interface BacktestPoint extends PricePoint {
  listingCount?: number;
}

/** An item and its stored hourly prices (any order). */
export interface BacktestSeries {
  item: ItemInfo;
  points: BacktestPoint[];
}

export interface BacktestOptions {
  settings: TradingSettings;
  /** Most gold one suggested deal may cost (as /deals: the per-deal cap). */
  budget: number;
  /** Days of history the bot looks back on for a "typical" price (the market's history window). */
  historyDays?: number;
  /** How long a bought item is given to sell before it counts as a miss. */
  holdDays?: number;
  /** Hours between replayed /deals runs (24 = once a day). */
  everyHours?: number;
  /** Deals per run, as /deals shows. */
  limit?: number;
  /** Only replay runs at or after this time. */
  from?: Date;
}

export type TradeOutcome = "sold" | "unsold" | "open";

export interface BacktestTrade {
  at: Date;
  itemId: number;
  itemName: string;
  kind: Deal["kind"];
  confidence: Confidence;
  quantity: number;
  cost: number;
  targetUnitPrice: number;
  expectedProfit: number;
  expectedDays: number;
  outcome: TradeOutcome;
  /** Hours from the suggestion until the price reached the listing price (sold trades). */
  hoursToSell: number | null;
  /** Profit after the AH cut and expense allowance; unsold trades are sold off at the last price seen. Null while open. */
  profit: number | null;
}

export interface BacktestGroup {
  trades: number;
  sold: number;
  unsold: number;
  /** sold / (sold + unsold); null with no finished trades. */
  hitRate: number | null;
  invested: number;
  profit: number;
  expectedProfit: number;
}

export interface BacktestResult {
  /** Replayed /deals runs. */
  runs: number;
  /** Runs that suggested nothing. */
  emptyRuns: number;
  from: Date | null;
  to: Date | null;
  holdDays: number;
  summary: BacktestGroup & {
    open: number;
    /** Median hours to sell, over sold trades. */
    medianHoursToSell: number | null;
    /** Median of the bot's own sell-time estimate (hours), over finished trades. */
    medianExpectedHours: number | null;
  };
  byConfidence: Record<Confidence, BacktestGroup>;
  trades: BacktestTrade[];
  /** Plain explanation when there is not enough history to replay. */
  note: string | null;
}

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** Hours of stored history before the first replayed run. */
export const BACKTEST_MIN_WARMUP_HOURS = 24;

const replayFreshness = (at: Date): Freshness => ({ status: "fresh", observedAt: at, ageMs: 0, actionable: true, explanation: "replay" });

/**
 * The auction book at a past hour, rebuilt from the stored hourly price: one
 * average listing at the lowest price and the rest of the supply at the item's
 * typical price. Full listings are only kept a day, so this is the best we can
 * do for older hours, and it is cautious: the replay never buys more than one
 * listing's worth at the cheap price.
 */
export function replayBook(p: BacktestPoint, typical: number | null): BookLevel[] {
  const total = Math.max(0, p.totalQuantity);
  if (total === 0 || p.minUnitPrice <= 0) return [];
  const atLowest = Math.min(total, Math.max(1, Math.round(total / Math.max(1, p.listingCount ?? 1))));
  const book: BookLevel[] = [{ unitPrice: p.minUnitPrice, quantity: atLowest }];
  const rest = total - atLowest;
  if (rest > 0) book.push({ unitPrice: Math.max(p.minUnitPrice, typical ?? p.minUnitPrice), quantity: rest });
  return book;
}

function emptyGroup(): BacktestGroup {
  return { trades: 0, sold: 0, unsold: 0, hitRate: null, invested: 0, profit: 0, expectedProfit: 0 };
}

function add(g: BacktestGroup, t: BacktestTrade): void {
  g.trades++;
  if (t.outcome === "open") return;
  if (t.outcome === "sold") g.sold++;
  else g.unsold++;
  g.invested += t.cost;
  g.profit += t.profit ?? 0;
  g.expectedProfit += t.expectedProfit;
  g.hitRate = g.sold / (g.sold + g.unsold);
}

/** Index of the first point with observedAt > t (points sorted oldest first). */
function after(times: readonly number[], t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid]! <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Replay /deals over stored hourly prices and check what happened next.
 *
 * At each replayed run the bot only sees history up to that hour, exactly as it
 * would have then. Every suggested deal is bought at its quoted cost and listed
 * at its suggested price. It counts as sold at the first later hour whose lowest
 * listing is at or above that price (cheaper listings had sold out, so ours was
 * at the front), and as unsold if that does not happen within `holdDays`; an
 * unsold buy is then sold at the last lowest price seen, after the AH cut.
 * Deals whose hold window has not ended yet and have not sold are "open".
 * Vendor flips sell at once.
 */
export function backtestDeals(series: readonly BacktestSeries[], opts: BacktestOptions): BacktestResult {
  const historyDays = opts.historyDays ?? 7;
  const holdDays = opts.holdDays ?? 7;
  const everyHours = Math.max(1, opts.everyHours ?? 24);
  const limit = opts.limit ?? 5;
  const { settings } = opts;

  const data = series
    .map((s) => {
      const pts = s.points.filter((p) => p.minUnitPrice > 0).sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
      return { item: s.item, pts, times: pts.map((p) => p.observedAt.getTime()) };
    })
    .filter((s) => s.pts.length > 0);
  const byId = new Map(data.map((s) => [s.item.id, s]));

  // Every stored hour, oldest first; replayed runs are taken from these.
  const hours = [...new Set(data.flatMap((s) => s.times))].sort((a, b) => a - b);
  const result: BacktestResult = {
    runs: 0,
    emptyRuns: 0,
    from: null,
    to: null,
    holdDays,
    summary: { ...emptyGroup(), open: 0, medianHoursToSell: null, medianExpectedHours: null },
    byConfidence: { high: emptyGroup(), medium: emptyGroup(), low: emptyGroup() },
    trades: [],
    note: null,
  };
  if (!hours.length) {
    result.note = "No price history is stored yet. Prices are saved every hour while the bot runs.";
    return result;
  }
  const first = hours[0]!;
  const last = hours[hours.length - 1]!;
  const start = Math.max(first + BACKTEST_MIN_WARMUP_HOURS * HOUR, opts.from?.getTime() ?? 0);
  const runs: number[] = [];
  let next = start;
  for (const h of hours) {
    if (h >= next) {
      runs.push(h);
      next = h + everyHours * HOUR - 5 * 60_000; // allow a few minutes of drift in the hourly pull
    }
  }
  if (!runs.length) {
    const have = Math.max(0, Math.round((last - first) / HOUR));
    result.note = `Only ${have} hour${have === 1 ? "" : "s"} of prices stored. A backtest needs at least ${BACKTEST_MIN_WARMUP_HOURS} hours of history before the first replayed day.`;
    return result;
  }

  for (const t of runs) {
    const inputs = [];
    for (const s of data) {
      const i = after(s.times, t) - 1;
      if (i < 0 || s.times[i] !== t) continue; // not listed that hour
      const lo = after(s.times, t - historyDays * DAY - 1);
      const history = s.pts.slice(lo, i);
      const now = s.pts[i]!;
      const typical = median(history.map((p) => p.minUnitPrice));
      // Quick skip: a flip needs the lowest price well under typical, and a vendor flip under the vendor price.
      const vendorCheap = s.item.vendorSellPrice > 0 && now.minUnitPrice < s.item.vendorSellPrice;
      if (!vendorCheap && (typical === null || now.minUnitPrice >= typical * 0.85)) continue;
      inputs.push({ item: s.item, book: replayBook(now, typical), history });
    }
    const found = findDeals({ inputs, settings, budget: opts.budget, freshness: replayFreshness(new Date(t)), limit });
    result.runs++;
    if (!found.deals.length) result.emptyRuns++;
    for (const d of found.deals) result.trades.push(settle(d, t, byId.get(d.itemId)!, holdDays, last, settings));
  }

  for (const tr of result.trades) {
    add(result.summary, tr);
    add(result.byConfidence[tr.confidence], tr);
    if (tr.outcome === "open") result.summary.open++;
  }
  result.summary.medianHoursToSell = median(result.trades.filter((t) => t.outcome === "sold").map((t) => t.hoursToSell!));
  result.summary.medianExpectedHours = median(result.trades.filter((t) => t.outcome !== "open").map((t) => Math.round(t.expectedDays * 24)));
  result.from = new Date(runs[0]!);
  result.to = new Date(last);
  return result;
}

function settle(
  d: Deal,
  t: number,
  s: { pts: BacktestPoint[]; times: number[] },
  holdDays: number,
  lastHour: number,
  settings: TradingSettings,
): BacktestTrade {
  const base = {
    at: new Date(t),
    itemId: d.itemId,
    itemName: d.itemName,
    kind: d.kind,
    confidence: d.confidence,
    quantity: d.buyQuantity,
    cost: d.totalCost,
    targetUnitPrice: d.targetUnitPrice,
    expectedProfit: d.expectedProfit,
    expectedDays: d.expectedDays,
  };
  if (d.kind === "vendor") return { ...base, outcome: "sold", hoursToSell: 0, profit: d.expectedProfit };
  const end = t + holdDays * DAY;
  const allowance = expenseAllowance(d.targetUnitPrice, settings.expenseAllowanceBps) * d.buyQuantity;
  const proceeds = (unit: number) => {
    const gross = unit * d.buyQuantity;
    return gross - ahCut(gross, settings.ahCutBps);
  };
  let lastSeen: BacktestPoint | null = null;
  for (let i = after(s.times, t); i < s.pts.length && s.times[i]! <= end; i++) {
    const p = s.pts[i]!;
    lastSeen = p;
    if (p.minUnitPrice >= d.targetUnitPrice) {
      return { ...base, outcome: "sold", hoursToSell: Math.round((s.times[i]! - t) / HOUR), profit: proceeds(d.targetUnitPrice) - allowance - d.totalCost };
    }
  }
  if (end > lastHour) return { ...base, outcome: "open", hoursToSell: null, profit: null };
  // Never reached the listing price: sell off by undercutting the last lowest price seen.
  const exit = lastSeen ? Math.max(1, lastSeen.minUnitPrice - 1) : Math.max(1, d.averageUnitCost);
  return { ...base, outcome: "unsold", hoursToSell: null, profit: proceeds(exit) - allowance - d.totalCost };
}
