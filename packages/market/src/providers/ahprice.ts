import type { ItemObservation } from "../observation";
import type { ProviderHealth } from "../types";
import { BaseLiveProvider, int, toDate, type LiveMarket, type LiveProviderConfig } from "./live";
import { PROVIDER_POLICIES, type RateLimit } from "./policy";

/** Items per AHPrice /prices call. */
export const AHPRICE_BATCH_SIZE = 50;

export interface AhpriceConfig extends LiveProviderConfig {
  /**
   * Batch mode: refresh a watchlist every `everyMinutes` in one or a few calls and
   * answer every command from that in-memory table until the next refresh, so
   * commands never spend the request budget. 0 or unset = call on demand.
   */
  batchEveryMinutes?: number;
}

/**
 * AHPrice (https://ahprice.com/developers, OpenAPI at /openapi.json).
 * Free tier is 10 requests an hour and 100 a day; one call prices up to 50
 * items. Pro key: `Authorization: Bearer ahp_...`.
 */
export class AhpriceProvider extends BaseLiveProvider {
  readonly policy = PROVIDER_POLICIES.ahprice;
  readonly batchEveryMinutes: number;
  private table = new Map<number, ItemObservation>();
  private tableAt: Date | null = null;
  private lastBatch: { at: Date; requested: number; priced: number; dropped: number; error?: string } | null = null;

  /** Present only in batch mode: lets /deals, /invest and valuations read the whole table. */
  readonly marketSummary?: (m: LiveMarket) => Promise<ItemObservation[]>;

  constructor(cfg: AhpriceConfig = {}) {
    super(cfg);
    this.batchEveryMinutes = Math.max(0, cfg.batchEveryMinutes ?? 0);
    if (this.batchEveryMinutes > 0) this.marketSummary = async () => this.tableRows();
  }

  protected baseUrl(): string {
    return this.cfg.baseUrl ?? "https://ahprice.com";
  }

  static realm(m: LiveMarket): string {
    return `${m.region}-${m.ruleset}-${m.faction}`;
  }

  supports(m: LiveMarket): boolean {
    return m.faction !== "neutral";
  }

  /** How many calls one batch may make so that refreshing every `batchEveryMinutes` stays inside the hourly and daily limits. */
  callsPerBatch(): number {
    if (!this.batchEveryMinutes) return 0;
    const limit: RateLimit = this.keyed && this.policy.keyedRateLimit ? this.policy.keyedRateLimit : this.policy.rateLimit;
    const perDay = 1440 / this.batchEveryMinutes;
    const perHour = 60 / this.batchEveryMinutes;
    const caps = [limit.perDay !== undefined ? Math.floor(limit.perDay / perDay) : Infinity, limit.perHour !== undefined ? Math.floor(limit.perHour / perHour) : Infinity, limit.perMinute ?? Infinity];
    return Math.max(0, Math.min(...caps));
  }

  /**
   * Refresh the watchlist in as few calls as the budget allows. Items beyond
   * the budget are dropped (and reported), never fetched on demand later.
   */
  async refreshBatch(m: LiveMarket, itemIds: number[]): Promise<{ requested: number; priced: number; dropped: number; calls: number }> {
    const unique = [...new Set(itemIds)];
    const maxItems = this.callsPerBatch() * AHPRICE_BATCH_SIZE;
    const ids = unique.slice(0, maxItems);
    const fresh = new Map<number, ItemObservation>();
    let calls = 0;
    let error: string | undefined;
    try {
      for (let i = 0; i < ids.length; i += AHPRICE_BATCH_SIZE) {
        const rows = await this.fetchPrices(m, ids.slice(i, i + AHPRICE_BATCH_SIZE), true);
        calls++;
        for (const o of rows) fresh.set(o.itemId, o);
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const dropped = unique.length - ids.length;
    this.lastBatch = { at: this.now(), requested: unique.length, priced: fresh.size, dropped, error };
    if (error && !fresh.size) throw new Error(error); // keep the previous table until it ages out
    // Replace the table with what this batch returned; older rows go.
    this.table = fresh;
    this.tableAt = this.now();
    return { requested: unique.length, priced: fresh.size, dropped: unique.length - ids.length, calls };
  }

  /** The batch table, if it is still within AHPrice's retention window (we keep answers at most an hour). */
  private tableRows(): ItemObservation[] {
    if (!this.tableAt) return [];
    if (this.now().getTime() - this.tableAt.getTime() > this.policy.maxStoreSeconds! * 1000) {
      this.table.clear();
      this.tableAt = null;
      return [];
    }
    return [...this.table.values()];
  }

  async items(m: LiveMarket, itemIds: number[]): Promise<ItemObservation[]> {
    if (this.batchEveryMinutes > 0) {
      const want = new Set(itemIds);
      return this.tableRows().filter((o) => want.has(o.itemId));
    }
    const out: ItemObservation[] = [];
    for (let i = 0; i < itemIds.length; i += AHPRICE_BATCH_SIZE) out.push(...(await this.fetchPrices(m, itemIds.slice(i, i + AHPRICE_BATCH_SIZE))));
    return out;
  }

  private async fetchPrices(m: LiveMarket, ids: number[], bypassCache = false): Promise<ItemObservation[]> {
    const qs = new URLSearchParams({ realm: AhpriceProvider.realm(m), faction: m.faction, ids: ids.join(",") });
    const { body } = await this.get(`/api/v1/prices?${qs}`, "json", { bypassCache });
    return parseAhpricePrices(body, m.key, this.now(), this.attribution());
  }

  override async health(): Promise<ProviderHealth> {
    const key = this.keyed ? "key configured" : "no key (free tier)";
    if (!this.batchEveryMinutes) return { ok: true, detail: key };
    const b = this.lastBatch;
    if (!b) return { ok: true, detail: `${key}; batched every ${this.batchEveryMinutes} min, first batch pending` };
    const mins = Math.round((this.now().getTime() - b.at.getTime()) / 60_000);
    const parts = [`${key}; batched every ${this.batchEveryMinutes} min`, `last ${mins}m ago: ${b.priced} of ${b.requested} items priced`];
    if (b.dropped) parts.push(`${b.dropped} over the ${this.callsPerBatch() * AHPRICE_BATCH_SIZE}-item budget`);
    if (b.error) parts.push(`error: ${b.error}`);
    return { ok: !b.error || b.priced > 0, detail: parts.join(", ") };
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
