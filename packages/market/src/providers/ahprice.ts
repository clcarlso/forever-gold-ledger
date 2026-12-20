import type { ItemObservation } from "../observation";
import { BaseLiveProvider, int, toDate, type LiveMarket } from "./live";
import { PROVIDER_POLICIES } from "./policy";

/**
 * AHPrice (https://ahprice.com/developers, OpenAPI at /openapi.json).
 * Free tier is only 10 requests an hour, so it is used for spot cross-checks
 * of up to 50 items per call. Pro key: `Authorization: Bearer ahp_...`.
 */
export class AhpriceProvider extends BaseLiveProvider {
  readonly policy = PROVIDER_POLICIES.ahprice;

  protected baseUrl(): string {
    return this.cfg.baseUrl ?? "https://ahprice.com";
  }

  static realm(m: LiveMarket): string {
    return `${m.region}-${m.ruleset}-${m.faction}`;
  }

  supports(m: LiveMarket): boolean {
    return m.faction !== "neutral";
  }

  async items(m: LiveMarket, itemIds: number[]): Promise<ItemObservation[]> {
    const out: ItemObservation[] = [];
    for (let i = 0; i < itemIds.length; i += 50) {
      const ids = itemIds.slice(i, i + 50);
      const qs = new URLSearchParams({ realm: AhpriceProvider.realm(m), faction: m.faction, ids: ids.join(",") });
      const { body } = await this.get(`/api/v1/prices?${qs}`);
      out.push(...parseAhpricePrices(body, m.key, this.now(), this.attribution()));
    }
    return out;
  }
}

/** Accepts a list of item-price objects, bare or under items/prices/results. */
export function parseAhpricePrices(body: unknown, marketKey: string, fetchedAt: Date, attribution: ItemObservation["attribution"]): ItemObservation[] {
  const b = body as Record<string, unknown> | unknown[];
  const rows = (Array.isArray(b) ? b : ((b as Record<string, unknown>).items ?? (b as Record<string, unknown>).prices ?? (b as Record<string, unknown>).results ?? [])) as Record<string, unknown>[];
  const out: ItemObservation[] = [];
  for (const r of rows) {
    const itemId = int(r.item_id);
    if (itemId === null) continue;
    const asOf = toDate(r.as_of) ?? fetchedAt;
    const age = int(r.data_age_seconds);
    const observedAt = toDate(r.last_seen_at) ?? (age !== null ? new Date(asOf.getTime() - age * 1000) : null);
    if (!observedAt) continue;
    out.push({
      provider: "ahprice",
      lineage: "player-scan:ahprice",
      itemId,
      marketKey,
      observedAt,
      fetchedAt,
      minUnitPrice: int(r.latest_floor_copper),
      quantity: null, // latest_floor_qty is the quantity at the floor only, not total supply
      typicalPrice: int(r.true_value_copper) ?? int(r.market_avg_copper),
      typicalLow: null,
      typicalHigh: null,
      soldPerDay: null,
      samples: int(r.samples),
      book: null,
      history: null,
      attribution: attribution && typeof r.url === "string" && r.url.startsWith("https://ahprice.com/") ? { ...attribution, url: r.url } : attribution,
    });
  }
  return out;
}
