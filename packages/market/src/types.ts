import type { Faction, Region, Ruleset } from "@fgl/core";

export interface MarketIdentity {
  region: Region;
  faction: Faction;
  ruleset: Ruleset;
  houseId: number;
  namespace: string;
  /** Blizzard ruleset id (2 = Normal on WoW: Forever), used in the auction route. */
  rulesetId?: number;
}

export interface NormalizedListing {
  auctionId: string;
  itemId: number;
  /** Variant key (random suffix etc.); "" for plain items. */
  variant: string;
  /** Buyout per unit in copper, or null for bid-only listings. */
  unitPrice: number | null;
  bid: number | null;
  quantity: number;
  timeLeft?: string;
}

export interface NormalizedSnapshot {
  provider: string;
  market: MarketIdentity;
  observedAt: Date;
  fetchedAt: Date;
  schemaVersion: number;
  listings: NormalizedListing[];
}

export interface AggregatePoint {
  itemId: number;
  observedAt: Date;
  minUnitPrice: number;
  totalQuantity: number;
  listingCount: number;
}

export interface ProviderHealth {
  ok: boolean;
  detail: string;
}

export interface MarketAdapter {
  /** Stable provider id stored with every snapshot ("fixture", "blizzard", "forever-ah"). */
  readonly provider: string;
  /** Human-readable source label for responses. */
  readonly label: string;
  /** Maximum retention for data from this provider (Blizzard: 30 days). */
  readonly ttlDays: number;
  fetchSnapshot(market: MarketIdentity): Promise<NormalizedSnapshot>;
  health(): Promise<ProviderHealth>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly retryable: boolean = true,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export class MarketValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketValidationError";
  }
}
