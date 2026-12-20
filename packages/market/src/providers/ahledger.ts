import type { ItemObservation } from "../observation";
import { BaseLiveProvider, int, num, toDate, type LiveMarket } from "./live";
import { PROVIDER_POLICIES } from "./policy";
import { ProviderError } from "../types";

/**
 * AHledger (https://ahledger.com/developers). Free key optional
 * (`Authorization: Bearer ahlk_...`). Terms: credit AHledger with a link
 * wherever data is shown, and keep nothing past the response's cache time.
 */
export class AhledgerProvider extends BaseLiveProvider {
  readonly policy = PROVIDER_POLICIES.ahledger;

  protected baseUrl(): string {
    return this.cfg.baseUrl ?? "https://api.ahledger.com";
  }

  static marketId(m: LiveMarket): string {
    return `forever.${m.ruleset}.${m.faction}.${m.region}`;
  }

  /** AHledger lists Normal, PvP and RP houses for Horde and Alliance (/v1/markets, 2026-12-20). */
  supports(m: LiveMarket): boolean {
    return m.faction !== "neutral" && ["normal", "pvp", "rp"].includes(m.ruleset);
  }

  /** /v1/pricetable/{market}: every item in one call (max 60 per market per hour). */
  async marketSummary(m: LiveMarket): Promise<ItemObservation[]> {
    const { body } = await this.get(`/v1/pricetable/${AhledgerProvider.marketId(m)}`, "text");
    return parseAhledgerPriceTable(String(body), m.key, this.now(), this.attribution());
  }

  /** /v1/prices/{market}/{itemId}: latest price plus history for one item. */
  async items(m: LiveMarket, itemIds: number[]): Promise<ItemObservation[]> {
    const out: ItemObservation[] = [];
    for (const id of itemIds) {
      const { body } = await this.get(`/v1/prices/${AhledgerProvider.marketId(m)}/${id}`);
      const o = parseAhledgerPrice(body, id, m.key, this.now(), this.attribution());
      if (o) out.push(o);
    }
    return out;
  }
}

/**
 * Price table format (from the docs): header `AHL1|market|unixtime|rowcount`,
 * then one row per item: id:median:minBuyout:quantity:median7d:median30d:low30d:high30d:soldPerDay×10[:more].
 * Empty fields are unknown. Rows are read by position; extra fields are ignored.
 */
export function parseAhledgerPriceTable(text: string, marketKey: string, fetchedAt: Date, attribution: ItemObservation["attribution"]): ItemObservation[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const header = lines.shift() ?? "";
  const [magic, , unixtime] = header.split("|");
  if (magic !== "AHL1") throw new ProviderError(`Unexpected AHledger price table header "${header.slice(0, 40)}"`, "ahledger", false);
  const observedAt = toDate(unixtime) ?? fetchedAt;
  const out: ItemObservation[] = [];
  for (const line of lines) {
    const f = line.split(":");
    const id = int(f[0]);
    if (id === null || id <= 0) continue;
    const at = (i: number) => int(f[i]);
    const sold10 = num(f[8]);
    out.push({
      provider: "ahledger",
      lineage: "player-scan:ahledger",
      itemId: id,
      marketKey,
      observedAt,
      fetchedAt,
      minUnitPrice: at(2),
      quantity: at(3),
      typicalPrice: at(4) ?? at(5) ?? at(1),
      typicalLow: at(6),
      typicalHigh: at(7),
      soldPerDay: sold10 === null ? null : sold10 / 10,
      samples: null,
      book: null,
      history: null,
      attribution,
    });
  }
  return out;
}

/** Single-item JSON. Field names from the docs; nesting under `latest` is tolerated. */
export function parseAhledgerPrice(body: unknown, itemId: number, marketKey: string, fetchedAt: Date, attribution: ItemObservation["attribution"]): ItemObservation | null {
  const b = (body ?? {}) as Record<string, unknown>;
  const l = (b.latest && typeof b.latest === "object" ? b.latest : b) as Record<string, unknown>;
  if (b.latest === null) return null; // market not scanned yet
  const observedAt = toDate(l.observedAt ?? b.observedAt);
  if (!observedAt) return null;
  const series = (Array.isArray(b.series) ? b.series : Array.isArray(l.series) ? l.series : []) as Record<string, unknown>[];
  const history = series
    .map((p) => ({ t: toDate(p.t), min: int(p.min), q: int(p.quantity) }))
    .filter((p): p is { t: Date; min: number; q: number | null } => p.t !== null && p.min !== null)
    .map((p) => ({ observedAt: p.t, minUnitPrice: p.min, totalQuantity: p.q ?? 0 }));
  const sales = (b.sales ?? l.sales) as Record<string, unknown> | undefined;
  const attr = b.attribution as Record<string, unknown> | undefined;
  return {
    provider: "ahledger",
    lineage: "player-scan:ahledger",
    itemId,
    marketKey,
    observedAt,
    fetchedAt,
    minUnitPrice: int(l.minBuyout),
    quantity: int(l.quantity),
    typicalPrice: int(l.median7d ?? b.median7d) ?? int(l.median),
    typicalLow: null,
    typicalHigh: null,
    soldPerDay: num(sales?.estimatedPerDay),
    samples: history.length || null,
    book: null,
    history: history.length ? history : null,
    attribution: attribution ? { ...attribution, url: typeof attr?.url === "string" && attr.url.startsWith("https://ahledger.com/") ? attr.url : attribution.url } : null,
  };
}
