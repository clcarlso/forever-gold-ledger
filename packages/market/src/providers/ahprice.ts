import type { ItemObservation } from "../observation";
import type { ProviderHealth } from "../types";
import { BaseLiveProvider, int, toDate, type LiveMarket, type LiveProviderConfig } from "./live";
import { PROVIDER_POLICIES, type RateLimit } from "./policy";

/** Items per AHPrice /prices call. */
export const AHPRICE_BATCH_SIZE = 50;

export interface AhpriceConfig extends LiveProviderConfig {
  /**
   * Batch mode: download the whole market every `batchEveryMinutes` in one call and
   * answer every command from that in-memory table until the next refresh, so
   * commands never spend the request budget. 0 or unset = call on demand.
   */
  batchEveryMinutes?: number;
}

/**
 * AHPrice (https://ahprice.com/developers, OpenAPI at /openapi.json).
 * Free tier is 10 requests an hour and 100 a day. /prices takes up to 50
 * items a call; /export/prices.csv returns every priced item of a market in
 * one call (free tier), which batch mode uses. Pro key: `Authorization: Bearer ahp_...`.
 */
export class AhpriceProvider extends BaseLiveProvider {
  readonly policy = PROVIDER_POLICIES.ahprice;
  readonly batchEveryMinutes: number;
  /** One downloaded table per auction house (market key), each kept at most an hour. */
  private tables = new Map<string, { rows: Map<number, ItemObservation>; at: Date }>();
  private lastBatch: { at: Date; priced: number; market: string; error?: string } | null = null;

  /** Present only in batch mode: lets /deals, /invest and valuations read the whole table. */
  readonly marketSummary?: (m: LiveMarket) => Promise<ItemObservation[]>;

  constructor(cfg: AhpriceConfig = {}) {
    super(cfg);
    this.batchEveryMinutes = Math.max(0, cfg.batchEveryMinutes ?? 0);
    if (this.batchEveryMinutes > 0) this.marketSummary = async (m) => this.tableRows(m.key);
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

  /** Whether refreshing every `batchEveryMinutes` (one call each) fits the hourly and daily limits. */
  batchFitsBudget(): boolean {
    if (!this.batchEveryMinutes) return false;
    const limit: RateLimit = this.keyed && this.policy.keyedRateLimit ? this.policy.keyedRateLimit : this.policy.rateLimit;
    const perDay = 1440 / this.batchEveryMinutes;
    const perHour = 60 / this.batchEveryMinutes;
    return (limit.perDay === undefined || perDay <= limit.perDay) && (limit.perHour === undefined || perHour <= limit.perHour);
  }

  /**
   * Download every priced item of the market in one call (/api/v1/export/prices.csv,
   * free tier) and replace the in-memory table. A failed download keeps the
   * previous table until it ages out.
   */
  async refreshBatch(m: LiveMarket): Promise<{ priced: number; calls: number }> {
    if (!this.batchFitsBudget()) throw new Error(`AHPrice: a batch every ${this.batchEveryMinutes} min would exceed the request limits`);
    const qs = new URLSearchParams({ realm: AhpriceProvider.realm(m), faction: m.faction });
    try {
      const { body } = await this.get(`/api/v1/export/prices.csv?${qs}`, "text", { bypassCache: true });
      const rows = parseAhpriceCsv(String(body), m.key, this.now(), this.attribution());
      if (!rows.length) throw new Error("AHPrice export had no priced items");
      const at = this.now();
      this.tables.set(m.key, { rows: new Map(rows.map((o) => [o.itemId, o])), at });
      this.lastBatch = { at, priced: rows.length, market: m.key };
      return { priced: rows.length, calls: 1 };
    } catch (err) {
      this.lastBatch = { at: this.now(), priced: 0, market: m.key, error: err instanceof Error ? err.message : String(err) };
      throw err;
    }
  }

  /** The batch table, if it is still within AHPrice's retention window (we keep answers at most an hour). */
  private tableRows(marketKey: string): ItemObservation[] {
    const t = this.tables.get(marketKey);
    if (!t) return [];
    if (this.now().getTime() - t.at.getTime() > this.policy.maxStoreSeconds! * 1000) {
      this.tables.delete(marketKey);
      return [];
    }
    return [...t.rows.values()];
  }

  /** Houses with a table still in memory. */
  get loadedMarkets(): string[] {
    return [...this.tables.keys()].filter((k) => this.tableRows(k).length > 0);
  }

  async items(m: LiveMarket, itemIds: number[]): Promise<ItemObservation[]> {
    if (this.batchEveryMinutes > 0) {
      const want = new Set(itemIds);
      return this.tableRows(m.key).filter((o) => want.has(o.itemId));
    }
    const out: ItemObservation[] = [];
    for (let i = 0; i < itemIds.length; i += AHPRICE_BATCH_SIZE) out.push(...(await this.fetchPrices(m, itemIds.slice(i, i + AHPRICE_BATCH_SIZE))));
    return out;
  }

  private async fetchPrices(m: LiveMarket, ids: number[]): Promise<ItemObservation[]> {
    const qs = new URLSearchParams({ realm: AhpriceProvider.realm(m), faction: m.faction, ids: ids.join(",") });
    const { body } = await this.get(`/api/v1/prices?${qs}`);
    return parseAhpricePrices(body, m.key, this.now(), this.attribution());
  }

  override async health(): Promise<ProviderHealth> {
    const key = this.keyed ? "key configured" : "no key (free tier)";
    if (!this.batchEveryMinutes) return { ok: true, detail: key };
    const b = this.lastBatch;
    const head = `${key}; whole market every ${this.batchEveryMinutes} min`;
    if (!b) return { ok: true, detail: `${head}, first download pending` };
    const mins = Math.round((this.now().getTime() - b.at.getTime()) / 60_000);
    const held = this.tableRows(b.market).length;
    if (b.error) return { ok: held > 0, detail: `${head}; last try ${mins}m ago failed (${b.error})${held ? `, still answering from the previous ${held} items` : ""}` };
    const houses = this.loadedMarkets;
    return { ok: true, detail: `${head}; last ${mins}m ago, ${b.priced} items${houses.length > 1 ? ` (${houses.length} houses loaded)` : ""}` };
  }
}

/** Split one CSV line, honouring double quotes ("" is a literal quote). */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * /api/v1/export/prices.csv: header
 * `item_id,name,market_avg_copper,latest_floor_copper,samples,last_seen_at,true_value_copper`,
 * read by column name. Rows without `last_seen_at` are skipped.
 */
export function parseAhpriceCsv(text: string, marketKey: string, fetchedAt: Date, attribution: ItemObservation["attribution"]): ItemObservation[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
  const header = splitCsvLine(lines.shift() ?? "").map((h) => h.trim());
  if (!header.includes("item_id")) throw new Error(`Unexpected AHPrice export header "${header.join(",").slice(0, 60)}"`);
  const rows = lines.map((l) => Object.fromEntries(splitCsvLine(l).map((v, i) => [header[i] ?? `_${i}`, v === "" ? null : v])));
  return parseAhpricePrices(rows, marketKey, fetchedAt, attribution);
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
