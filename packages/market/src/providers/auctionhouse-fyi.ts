import type { ItemObservation } from "../observation";
import { median } from "@fgl/engine";
import { BaseLiveProvider, int, type LiveMarket } from "./live";
import { PROVIDER_POLICIES } from "./policy";

/**
 * AuctionHouse.fyi (https://auctionhouse.fyi/docs/api). Anonymous reads get
 * hourly prices and 7 days of history. Live updates, minute candles,
 * order-book depth and volume need contributor or premium access.
 */
export class AuctionhouseFyiProvider extends BaseLiveProvider {
  readonly policy = PROVIDER_POLICIES["auctionhouse-fyi"];

  protected baseUrl(): string {
    return this.cfg.baseUrl ?? "https://auctionhouse.fyi";
  }

  static marketId(m: LiveMarket): string {
    return `forever.${m.ruleset}.${m.faction}.${m.region}`;
  }

  supports(m: LiveMarket): boolean {
    return m.region === "us" && m.faction !== "neutral" && ["normal", "pvp", "rp"].includes(m.ruleset);
  }

  async items(m: LiveMarket, itemIds: number[]): Promise<ItemObservation[]> {
    const out: ItemObservation[] = [];
    for (const id of itemIds) {
      // ItemKey encoding for plain items is assumed to be the item id; verify on first live use.
      const { body } = await this.get(`/api/v1/ah/${AuctionhouseFyiProvider.marketId(m)}/${id}`);
      const o = parseFyiPrice(body, id, m.key, this.now(), this.attribution());
      if (o) out.push(o);
    }
    return out;
  }
}

/** row = [unitCopper|null, quantity, observedAtMs]; days = [[utcEpochDay, low, last, quantity], ...] */
export function parseFyiPrice(body: unknown, itemId: number, marketKey: string, fetchedAt: Date, attribution: ItemObservation["attribution"]): ItemObservation | null {
  const b = (body ?? {}) as { row?: unknown; days?: unknown };
  if (!Array.isArray(b.row)) return null;
  const [unit, qty, at] = b.row as unknown[];
  const observedAtMs = int(at);
  if (observedAtMs === null) return null;
  const days = (Array.isArray(b.days) ? b.days : []) as unknown[][];
  const history = days
    .map((d) => ({ day: int(d[0]), low: int(d[1]), last: int(d[2]), q: int(d[3]) }))
    .filter((d) => d.day !== null && (d.last ?? d.low) !== null)
    .map((d) => ({ observedAt: new Date(d.day! * 86_400_000), minUnitPrice: (d.low ?? d.last)!, totalQuantity: d.q ?? 0, last: (d.last ?? d.low)! }));
  const typical = median(history.slice(-7).map((h) => h.last));
  return {
    provider: "auctionhouse-fyi",
    lineage: "player-scan:auctionhouse-fyi",
    itemId,
    marketKey,
    observedAt: new Date(observedAtMs),
    fetchedAt,
    minUnitPrice: int(unit),
    quantity: int(qty),
    typicalPrice: typical,
    typicalLow: null,
    typicalHigh: null,
    soldPerDay: null,
    samples: history.length || null,
    book: null,
    history: history.length ? history.map(({ last: _l, ...p }) => p) : null,
    attribution,
  };
}
