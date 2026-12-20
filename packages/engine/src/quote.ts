import type { BookLevel } from "./types";

export interface QuoteFill {
  unitPrice: number;
  quantity: number;
}

export interface Quote {
  requested: number;
  /** Units the book can actually supply (never fabricated beyond the book). */
  filled: number;
  shortfall: number;
  totalCost: number;
  /** Quantity-weighted average unit price of the fill, rounded up; null if nothing filled. */
  averageUnitPrice: number | null;
  /** Most expensive unit price needed to complete the fill. */
  marginalUnitPrice: number | null;
  lowestUnitPrice: number | null;
  /** Buyout units listed in total (ignoring any max price). */
  availableQuantity: number;
  listingCount: number;
  fills: QuoteFill[];
}

export class MarketMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketMismatchError";
  }
}

/** Buyout levels sorted cheapest first. Bid-only and empty listings are excluded. */
export function buyoutLevels(book: readonly BookLevel[], marketKey?: string): BookLevel[] {
  const keys = new Set(book.map((l) => l.marketKey).filter(Boolean));
  if (keys.size > 1 || (marketKey && keys.size === 1 && !keys.has(marketKey))) {
    throw new MarketMismatchError(`Order book mixes or mismatches markets: ${[...keys].join(", ")}`);
  }
  return book
    .filter((l) => l.unitPrice !== null && l.unitPrice > 0 && l.quantity > 0)
    .sort((a, b) => a.unitPrice! - b.unitPrice!);
}

/**
 * Walk the book to price `quantity` units. A single cheap unit cannot set the
 * bulk cost: every unit is paid at its own level. When `maxUnitPrice` is set,
 * levels above it are not used.
 */
export function quoteBuy(
  book: readonly BookLevel[],
  quantity: number,
  opts: { maxUnitPrice?: number; marketKey?: string } = {},
): Quote {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new RangeError("quantity must be a positive whole number");
  const levels = buyoutLevels(book, opts.marketKey);
  const availableQuantity = levels.reduce((n, l) => n + l.quantity, 0);
  let remaining = quantity;
  let totalCost = 0;
  const fills: QuoteFill[] = [];
  for (const level of levels) {
    if (remaining === 0) break;
    const price = level.unitPrice!;
    if (opts.maxUnitPrice !== undefined && price > opts.maxUnitPrice) break;
    const take = Math.min(remaining, level.quantity);
    totalCost += take * price;
    remaining -= take;
    const last = fills[fills.length - 1];
    if (last && last.unitPrice === price) last.quantity += take;
    else fills.push({ unitPrice: price, quantity: take });
  }
  const filled = quantity - remaining;
  return {
    requested: quantity,
    filled,
    shortfall: remaining,
    totalCost,
    averageUnitPrice: filled > 0 ? Math.ceil(totalCost / filled) : null,
    marginalUnitPrice: fills.length ? fills[fills.length - 1]!.unitPrice : null,
    lowestUnitPrice: levels[0]?.unitPrice ?? null,
    availableQuantity,
    listingCount: levels.length,
    fills,
  };
}

/** Lowest ask left after removing the first `consumed` units from the book. */
export function lowestAskAfter(book: readonly BookLevel[], consumed: number): number | null {
  let left = consumed;
  for (const level of buyoutLevels(book)) {
    if (left >= level.quantity) {
      left -= level.quantity;
      continue;
    }
    return level.unitPrice;
  }
  return null;
}
