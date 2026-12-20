import { z } from "zod";
import type { MarketAdapter, MarketIdentity, NormalizedListing, NormalizedSnapshot, ProviderHealth } from "./types";
import { ProviderError } from "./types";

/**
 * Blizzard Battle.net read-only auction adapter.
 *
 * NOT VERIFIED against WoW Forever. The PRD records observations (namespace
 * dynamic-forever-us, ruleset 2, Horde house 114) and warns that undocumented
 * routing may not be stable, so the auctions path is configurable. Do not run
 * against the live API until the client is registered, the Developer API Terms
 * are reviewed, and the house mapping is checked against in-game listings.
 */
export interface BlizzardConfig {
  clientId: string;
  clientSecret: string;
  apiHost: string; // https://us.api.blizzard.com
  oauthUrl: string; // https://oauth.battle.net/token
  /** e.g. "/data/wow/auctions/{houseId}" or "/data/wow/connected-realm/{realmId}/auctions/{houseId}" */
  auctionsPath: string;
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

  auctionsUrl(market: MarketIdentity): string {
    const path = this.cfg.auctionsPath.replace("{houseId}", String(market.houseId));
    const url = new URL(path, this.cfg.apiHost);
    url.searchParams.set("namespace", market.namespace);
    url.searchParams.set("locale", this.cfg.locale);
    return url.toString();
  }

  async fetchSnapshot(market: MarketIdentity): Promise<NormalizedSnapshot> {
    if (market.namespace !== this.cfg.namespace) {
      throw new ProviderError(`Namespace ${market.namespace} does not match the configured ${this.cfg.namespace}`, this.provider, false);
    }
    const token = await this.accessToken();
    const res = await this.fetchWithBackoff(this.auctionsUrl(market), token);
    const lastModified = res.headers.get("last-modified");
    const fetchedAt = this.now();
    const observedAt = lastModified ? new Date(lastModified) : fetchedAt;
    const { listings } = normalizeBlizzardAuctions(await res.json());
    return { provider: this.provider, market, observedAt, fetchedAt, schemaVersion: 1, listings };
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
