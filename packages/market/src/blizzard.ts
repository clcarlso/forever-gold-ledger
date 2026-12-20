import { z } from "zod";
import type { MarketAdapter, MarketIdentity, NormalizedListing, NormalizedSnapshot, ProviderHealth } from "./types";
import { ProviderError } from "./types";

/**
 * Blizzard Battle.net read-only auction adapter.
 *
 * Checked against WoW: Forever on 2026-12-20 (namespace dynamic-forever-us):
 * - /data/wow/ruleset/2/auctions/114 answers the Normal Horde house: every
 *   non-commodity auction (gear etc.), `buyout` per auction, quantity 1.
 * - /data/wow/ruleset/2/auctions/114/commodities answers the stackable goods
 *   (ore, bars, cloth...), priced by `unit_price`.
 * - The old /data/wow/auctions/114 route returns 404.
 * A snapshot is both answers merged. Paths stay configurable because the
 * routing is undocumented and may change.
 */
export interface BlizzardConfig {
  clientId: string;
  clientSecret: string;
  apiHost: string; // https://us.api.blizzard.com
  oauthUrl: string; // https://oauth.battle.net/token
  /** e.g. "/data/wow/ruleset/{rulesetId}/auctions/{houseId}" */
  auctionsPath: string;
  /** Commodities route; defaults to `${auctionsPath}/commodities`. "" = do not fetch commodities. */
  commoditiesPath?: string;
  namespace: string;
  locale: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

const auctionSchema = z.object({
  id: z.union([z.number(), z.string()]),
  item: z.object({ id: z.number().int().positive() }).passthrough(),
  quantity: z.number().int().positive(),
  bid: z.number().int().nonnegative().optional(),
  buyout: z.number().int().nonnegative().optional(),
  unit_price: z.number().int().nonnegative().optional(),
  time_left: z.string().optional(),
});
export const blizzardAuctionsSchema = z.object({ auctions: z.array(z.unknown()).default([]) }).passthrough();

/** Variant key from item modifiers (rand, seed, bonus lists...), excluding id. */
export function variantKey(item: Record<string, unknown>): string {
  const keys = Object.keys(item)
    .filter((k) => k !== "id")
    .sort();
  if (keys.length === 0) return "";
  return JSON.stringify(keys.map((k) => [k, item[k]]));
}

export interface NormalizeResult {
  listings: NormalizedListing[];
  rejected: number;
}

/**
 * Normalize a Blizzard auctions payload. Prices are copper. `unit_price` is used
 * for commodities; otherwise buyout ÷ quantity (rounded up, so quotes never
 * understate cost). Listings with no buyout are bid-only.
 */
export function normalizeBlizzardAuctions(payload: unknown): NormalizeResult {
  const parsed = blizzardAuctionsSchema.parse(payload);
  const listings: NormalizedListing[] = [];
  let rejected = 0;
  for (const raw of parsed.auctions) {
    const r = auctionSchema.safeParse(raw);
    if (!r.success) {
      rejected++;
      continue;
    }
    const a = r.data;
    let unitPrice: number | null = null;
    if (a.unit_price !== undefined && a.unit_price > 0) unitPrice = a.unit_price;
    else if (a.buyout !== undefined && a.buyout > 0) unitPrice = Math.ceil(a.buyout / a.quantity);
    listings.push({
      auctionId: String(a.id),
      itemId: a.item.id,
      variant: variantKey(a.item as Record<string, unknown>),
      unitPrice,
      bid: a.bid ?? null,
      quantity: a.quantity,
      timeLeft: a.time_left,
    });
  }
  return { listings, rejected };
}

/** The auction route WoW: Forever answers (ruleset 2 = Normal). */
export const BLIZZARD_DEFAULT_AUCTIONS_PATH = "/data/wow/ruleset/{rulesetId}/auctions/{houseId}";
/** Older default; returns 404 on WoW: Forever, so an old .env must not keep it. */
export const BLIZZARD_LEGACY_AUCTIONS_PATH = "/data/wow/auctions/{houseId}";

/** The auction route to use: the legacy value counts as unset (with a warning). */
export function resolveAuctionsPath(path: string | undefined, warn: (message: string) => void = console.warn): string {
  const p = path?.trim();
  if (!p) return BLIZZARD_DEFAULT_AUCTIONS_PATH;
  if (p.replace(/\/+$/, "") === BLIZZARD_LEGACY_AUCTIONS_PATH) {
    warn(`BLIZZARD_AUCTIONS_PATH=${BLIZZARD_LEGACY_AUCTIONS_PATH} is the old route (404 on WoW: Forever); using ${BLIZZARD_DEFAULT_AUCTIONS_PATH}. Remove the line from .env.`);
    return BLIZZARD_DEFAULT_AUCTIONS_PATH;
  }
  return p;
}

export class BlizzardAdapter implements MarketAdapter {
  readonly provider = "blizzard";
  readonly label = "Blizzard Battle.net API";
  readonly ttlDays = 30;
  private token: { value: string; expiresAt: number } | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly cfg: BlizzardConfig) {
    this.fetchImpl = cfg.fetch ?? fetch;
    this.now = cfg.now ?? (() => new Date());
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now().getTime() + 60_000) return this.token.value;
    const res = await this.fetchImpl(this.cfg.oauthUrl, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    if (!res.ok) throw new ProviderError(`Battle.net token request failed (${res.status})`, this.provider, res.status >= 500);
    const body = z.object({ access_token: z.string(), expires_in: z.number() }).parse(await res.json());
    this.token = { value: body.access_token, expiresAt: this.now().getTime() + body.expires_in * 1000 };
    return body.access_token;
  }

  private url(template: string, market: MarketIdentity): string {
    const path = template.replace("{houseId}", String(market.houseId)).replace("{rulesetId}", String(market.rulesetId ?? 2));
    const url = new URL(path, this.cfg.apiHost);
    url.searchParams.set("namespace", market.namespace);
    url.searchParams.set("locale", this.cfg.locale);
    return url.toString();
  }

  auctionsUrl(market: MarketIdentity): string {
    return this.url(this.cfg.auctionsPath, market);
  }

  commoditiesUrl(market: MarketIdentity): string | null {
    const template = this.cfg.commoditiesPath ?? `${this.cfg.auctionsPath.replace(/\/+$/, "")}/commodities`;
    return template ? this.url(template, market) : null;
  }

  /** Auctions and commodities for the house, merged into one snapshot. */
  async fetchSnapshot(market: MarketIdentity): Promise<NormalizedSnapshot> {
    if (market.namespace !== this.cfg.namespace) {
      throw new ProviderError(`Namespace ${market.namespace} does not match the configured ${this.cfg.namespace}`, this.provider, false);
    }
    const token = await this.accessToken();
    const urls = [this.auctionsUrl(market), this.commoditiesUrl(market)].filter((u): u is string => u !== null);
    const fetchedAt = this.now();
    const listings: NormalizedListing[] = [];
    let observedAt: Date | null = null;
    for (const url of urls) {
      const res = await this.fetchWithBackoff(url, token);
      const lastModified = res.headers.get("last-modified");
      const at = lastModified ? new Date(lastModified) : fetchedAt;
      // The older of the two answers dates the snapshot, so it never looks fresher than its oldest part.
      if (!observedAt || at < observedAt) observedAt = at;
      // A loop, not push(...spread): one answer holds ~150k auctions, past the call-argument limit.
      for (const l of normalizeBlizzardAuctions(await res.json()).listings) listings.push(l);
    }
    return { provider: this.provider, market, observedAt: observedAt ?? fetchedAt, fetchedAt, schemaVersion: 1, listings };
  }

  private async fetchWithBackoff(url: string, token: string, attempts = 3): Promise<Response> {
    let lastError: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await this.fetchImpl(url, { headers: { authorization: `Bearer ${token}` } });
        if (res.ok) return res;
        if (res.status === 429 || res.status >= 500) {
          lastError = new ProviderError(`Battle.net returned ${res.status}`, this.provider, true);
        } else {
          throw new ProviderError(`Battle.net returned ${res.status}`, this.provider, false);
        }
      } catch (err) {
        if (err instanceof ProviderError && !err.retryable) throw err;
        lastError = err;
      }
      await new Promise((r) => setTimeout(r, 250 * 2 ** i));
    }
    throw lastError instanceof Error ? lastError : new ProviderError("Battle.net request failed", this.provider);
  }

  async health(): Promise<ProviderHealth> {
    try {
      await this.accessToken();
      return { ok: true, detail: "Battle.net token OK" };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }
}
