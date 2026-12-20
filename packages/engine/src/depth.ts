import { buyoutLevels } from "./quote";
import { median } from "./stats";
import type { BookLevel } from "./types";

/**
 * Market depth, spread and competition, read from the stored order book.
 *
 * Blizzard listings carry no seller names (and we never store any), so
 * "competition" is measured from listings: how many sit near the cheapest
 * price, and how many new listings since the previous scan undercut it.
 */

/** One price in the book: every listing at that unit price added together. */
export interface DepthLevel {
  unitPrice: number;
  quantity: number;
  listings: number;
  /** Units at this price or cheaper. */
  cumulative: number;
  /** True when this price holds an unusually large stack (a "wall" sellers must beat). */
  wall: boolean;
}

export interface MarketDepth {
  levels: DepthLevel[];
  totalUnits: number;
  totalListings: number;
  lowest: number | null;
  /** Units listed within 5%, 10% and 25% of the cheapest price. */
  bands: { pct: number; upTo: number; units: number }[];
  /** Wall levels, cheapest first. */
  walls: DepthLevel[];
}

/** A wall holds at least this many units… */
export const MIN_WALL_UNITS = 10;
/** …and at least this share of everything listed… */
export const WALL_SHARE = 0.2;
/** …and at least this many times the typical (median) price level. */
export const WALL_MULTIPLE = 3;

export function marketDepth(book: readonly BookLevel[]): MarketDepth {
  const levels: DepthLevel[] = [];
  let totalListings = 0;
  for (const l of buyoutLevels(book)) {
    totalListings++;
    const last = levels[levels.length - 1];
    if (last && last.unitPrice === l.unitPrice) {
      last.quantity += l.quantity;
      last.listings++;
    } else levels.push({ unitPrice: l.unitPrice!, quantity: l.quantity, listings: 1, cumulative: 0, wall: false });
  }
  let cum = 0;
  for (const l of levels) l.cumulative = cum += l.quantity;
  const totalUnits = cum;
  const typicalLevel = median(levels.map((l) => l.quantity)) ?? 0;
  for (const l of levels) {
    l.wall =
      levels.length >= 2 &&
      l.quantity >= MIN_WALL_UNITS &&
      l.quantity >= totalUnits * WALL_SHARE &&
      l.quantity >= typicalLevel * WALL_MULTIPLE;
  }
  // With only two prices the median is their average, so a wall needs the other side to be small.
  if (levels.length === 2) {
    const [a, b] = levels as [DepthLevel, DepthLevel];
    a.wall = a.wall || (a.quantity >= MIN_WALL_UNITS && a.quantity >= b.quantity * WALL_MULTIPLE);
    b.wall = b.wall || (b.quantity >= MIN_WALL_UNITS && b.quantity >= a.quantity * WALL_MULTIPLE);
  }
  const lowest = levels[0]?.unitPrice ?? null;
  const bands = [5, 10, 25].map((pct) => {
    const upTo = lowest === null ? 0 : Math.floor((lowest * (100 + pct)) / 100);
    return { pct, upTo, units: levels.filter((l) => l.unitPrice <= upTo).reduce((n, l) => n + l.quantity, 0) };
  });
  return { levels, totalUnits, totalListings, lowest, bands, walls: levels.filter((l) => l.wall) };
}

export type SpreadLabel = "wide" | "some room" | "tight" | "above typical";

export interface Spread {
  lowest: number;
  typical: number;
  /** typical − lowest, in copper. Negative when the cheapest listing is above the typical price. */
  gap: number;
  /** gap ÷ typical, in basis points. */
  gapBps: number;
  /** Next higher price in the book (what you'd list just under after buying the cheapest level). */
  nextPrice: number | null;
  /** (nextPrice − lowest) ÷ lowest in basis points: the jump to the next listing. */
  nextGapBps: number | null;
  label: SpreadLabel;
}

/**
 * Spreads under this much leave nothing after the 5% AH cut and a small
 * allowance; above WIDE they usually leave a real margin.
 */
export const TIGHT_SPREAD_BPS = 800;
export const WIDE_SPREAD_BPS = 2_000;

/**
 * Stock-market "bid-ask" spread for the AH: the cheapest listing (what you'd pay)
 * against the typical price (roughly what things sell for).
 */
export function spread(depth: MarketDepth, typical: number | null): Spread | null {
  if (depth.lowest === null || typical === null || typical <= 0) return null;
  const lowest = depth.lowest;
  const gap = typical - lowest;
  const gapBps = Math.round((gap * 10_000) / typical);
  const nextPrice = depth.levels[1]?.unitPrice ?? null;
  const nextGapBps = nextPrice !== null ? Math.round(((nextPrice - lowest) * 10_000) / lowest) : null;
  const label: SpreadLabel = gap < 0 ? "above typical" : gapBps >= WIDE_SPREAD_BPS ? "wide" : gapBps >= TIGHT_SPREAD_BPS ? "some room" : "tight";
  return { lowest, typical, gap, gapBps, nextPrice, nextGapBps, label };
}

export type CompetitionLevel = "low" | "medium" | "high";

export interface Competition {
  listings: number;
  priceLevels: number;
  /** Listings within 5% of the cheapest price: the crowd you'd undercut to sell first. */
  nearFloorListings: number;
  nearFloorUnits: number;
  /** New listings since the previous scan. Null without a previous book. */
  newListings: number | null;
  /** New listings priced under the previous scan's cheapest price. Null without a previous book. */
  undercuts: number | null;
  /** True when the cheapest prices step down in small increments (a running undercut war). */
  undercutLadder: boolean;
  level: CompetitionLevel;
}

export const BUSY_NEAR_FLOOR = 3;
export const CROWDED_NEAR_FLOOR = 8;

/**
 * How crowded the item's market is. `previous` is the same item's book from the
 * scan before; auction ids that are new since then and priced under its
 * cheapest listing count as undercuts.
 */
export function competition(book: readonly BookLevel[], previous?: readonly BookLevel[] | null): Competition {
  const depth = marketDepth(book);
  const near = depth.bands[0]!;
  const nearFloorListings = depth.levels.filter((l) => l.unitPrice <= near.upTo).reduce((n, l) => n + l.listings, 0);
  let newListings: number | null = null;
  let undercuts: number | null = null;
  if (previous) {
    const prev = buyoutLevels(previous);
    const before = new Set(prev.map((l) => l.auctionId).filter(Boolean));
    const prevLowest = prev[0]?.unitPrice ?? null;
    const fresh = buyoutLevels(book).filter((l) => l.auctionId && !before.has(l.auctionId));
    newListings = fresh.length;
    undercuts = prevLowest === null ? 0 : fresh.filter((l) => l.unitPrice! < prevLowest).length;
  }
  // An undercut ladder: the four cheapest prices each step down by at most 2%.
  const top = depth.levels.slice(0, 4);
  const undercutLadder = top.length >= 4 && top.every((l, i) => i === 0 || (l.unitPrice - top[i - 1]!.unitPrice) * 50 <= top[i - 1]!.unitPrice);
  const level: CompetitionLevel =
    nearFloorListings >= CROWDED_NEAR_FLOOR || (undercuts ?? 0) >= 3
      ? "high"
      : nearFloorListings >= BUSY_NEAR_FLOOR || (undercuts ?? 0) >= 1 || undercutLadder
        ? "medium"
        : "low";
  return {
    listings: depth.totalListings,
    priceLevels: depth.levels.length,
    nearFloorListings,
    nearFloorUnits: near.units,
    newListings,
    undercuts,
    undercutLadder,
    level,
  };
}

/** Deal score multiplier: crowded markets eat margin through undercutting. */
export const COMPETITION_WEIGHT: Record<CompetitionLevel, number> = { low: 1, medium: 0.9, high: 0.75 };

export interface DepthAnalysis {
  depth: MarketDepth;
  spread: Spread | null;
  competition: Competition;
}

export function analyzeDepth(book: readonly BookLevel[], typical: number | null, previous?: readonly BookLevel[] | null): DepthAnalysis {
  const depth = marketDepth(book);
  return { depth, spread: spread(depth, typical), competition: competition(book, previous) };
}

/**
 * After buying `consumed` units from the bottom of the book, the first wall
 * still listed at or below `ceiling` (a stack you'd sell against), if any.
 */
export function wallAfter(depth: MarketDepth, consumed: number, ceiling: number): { unitPrice: number; quantity: number } | null {
  for (const l of depth.walls) {
    if (l.unitPrice > ceiling) return null;
    const left = Math.min(l.quantity, l.cumulative - consumed);
    if (left >= MIN_WALL_UNITS) return { unitPrice: l.unitPrice, quantity: left };
  }
  return null;
}
