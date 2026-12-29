/** One ask in the order book (a listing, or several listings at the same unit price). */
export interface BookLevel {
  unitPrice: number | null; // copper per unit; null when the listing is bid-only
  quantity: number;
  auctionId?: string;
  /** Market the listing came from; quotes refuse to mix markets. */
  marketKey?: string;
  timeLeft?: string;
}

export interface PricePoint {
  observedAt: Date;
  /** Lowest buyout unit price at that observation. */
  minUnitPrice: number;
  /** Units listed with a buyout at that observation. */
  totalQuantity: number;
}

/** "quest": quest items and keys (Blizzard item classes 12 and 13), never suggested for resale. */
export type ItemCategory = "trade-goods" | "consumable" | "gear" | "quest" | "other";

export interface ItemInfo {
  id: number;
  name: string;
  category: ItemCategory;
  vendorSellPrice: number; // copper per unit a vendor pays; 0 if none
  /** The vendor price is Classic's, not Forever's own: probably right, but to be checked in game. */
  vendorPriceUnconfirmed?: boolean;
  vendorBuyPrice: number | null; // copper per unit a vendor sells for, if sold by vendors
}

export type Confidence = "high" | "medium" | "low";
