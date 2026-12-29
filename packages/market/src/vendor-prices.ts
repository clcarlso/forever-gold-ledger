import { asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { items, type Db } from "@fgl/db";
import { ProviderError } from "./types";

/**
 * What a vendor pays per unit, for /deals and Vendor flips. The auction data
 * and the Umbral Market catalog don't carry it, so it is read item by item
 * from Blizzard's item API and kept in the items table.
 */
export interface VendorPriceSource {
  readonly id: string;
  /** Copper per unit a vendor pays (0 = vendors don't buy it), or null when the source doesn't know the item. */
  vendorSellPrice(itemId: number): Promise<number | null>;
}

export interface BlizzardVendorPriceConfig {
  clientId: string;
  clientSecret: string;
  apiHost: string;
  oauthUrl: string;
  /** WoW: Forever's own item data. Classic prices are never used: they may differ, and a wrong one loses gold. */
  namespace: string;
  locale: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

export const DEFAULT_ITEM_NAMESPACE = "static-forever-us";

const copperOf = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

/**
 * `sell_price`, and the one in the tooltip preview when there is one. They have
 * been seen to disagree on retail, so the lower wins: a flip is never promised
 * on the higher number.
 */
export function parseVendorSellPrice(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { sell_price?: unknown; preview_item?: { sell_price?: { value?: unknown } | null } | null };
  const prices = [copperOf(b.sell_price), copperOf(b.preview_item?.sell_price?.value)].filter((p): p is number => p !== null);
  return prices.length ? Math.min(...prices) : null;
}

/** /data/wow/item/{id} with the app's own token (client credentials). */
export class BlizzardVendorPrices implements VendorPriceSource {
  readonly id = "blizzard";
  private token: Promise<{ value: string; expiresAt: number }> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(private readonly cfg: BlizzardVendorPriceConfig) {
    this.fetchImpl = cfg.fetch ?? fetch;
    this.now = cfg.now ?? (() => new Date());
  }

  private async accessToken(): Promise<string> {
    const current = await this.token?.catch(() => null);
    if (current && current.expiresAt > this.now().getTime() + 60_000) return current.value;
    this.token = this.requestToken();
    return (await this.token).value;
  }

  private async requestToken(): Promise<{ value: string; expiresAt: number }> {
    const res = await this.fetchImpl(this.cfg.oauthUrl, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    if (!res.ok) throw new ProviderError(`Battle.net token request failed (${res.status})`, "blizzard", res.status >= 500);
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") throw new ProviderError("Battle.net token response had no token", "blizzard", false);
    return { value: body.access_token, expiresAt: this.now().getTime() + (typeof body.expires_in === "number" ? body.expires_in : 3600) * 1000 };
  }

  async vendorSellPrice(itemId: number): Promise<number | null> {
    const token = await this.accessToken();
    const url = new URL(`/data/wow/item/${itemId}`, this.cfg.apiHost);
    url.searchParams.set("namespace", this.cfg.namespace);
    url.searchParams.set("locale", this.cfg.locale);
    const res = await this.fetchImpl(url.toString(), { headers: { authorization: `Bearer ${token}` } });
    // Blizzard's Forever item data has gaps: some auction items answer 404.
    if (res.status === 404) return null;
    if (!res.ok) throw new ProviderError(`Battle.net returned ${res.status}`, "blizzard", res.status === 429 || res.status >= 500);
    return parseVendorSellPrice(await res.json());
  }
}

export interface VendorPriceSyncOptions {
  now?: () => Date;
  /** Requests at a time. Default 5 (Blizzard allows 100 a second, 36,000 an hour). */
  concurrency?: number;
  /** Most items asked about in one run. */
  limit?: number;
  /** Ask again after this many days. */
  refreshDays?: number;
}

export interface VendorPriceSyncResult {
  checked: number;
  /** Items the source knows. */
  known: number;
  /** Still to check (when limited or stopped by an error). */
  remaining: number;
  error?: string;
}

const BATCH = 100;

/**
 * Ask the source about every item not checked lately and store the answers in
 * batches, so a restart carries on where it stopped. Stops at the first batch
 * with an error (rate limit, outage); the unanswered items are asked next run.
 */
export async function syncVendorPrices(db: Db, source: VendorPriceSource, opts: VendorPriceSyncOptions = {}): Promise<VendorPriceSyncResult> {
  const now = opts.now ?? (() => new Date());
  const cutoff = new Date(now().getTime() - (opts.refreshDays ?? 14) * 86_400_000);
  const due = await db
    .select({ id: items.id })
    .from(items)
    .where(or(isNull(items.vendorCheckedAt), lt(items.vendorCheckedAt, cutoff)))
    .orderBy(sql`${items.vendorCheckedAt} asc nulls first`, asc(items.id));
  const ids = due.map((r) => r.id).slice(0, opts.limit ?? due.length);
  const result: VendorPriceSyncResult = { checked: 0, known: 0, remaining: due.length };
  for (let i = 0; i < ids.length && !result.error; i += BATCH) {
    const queue = ids.slice(i, i + BATCH);
    const answers: { id: number; price: number | null }[] = [];
    await Promise.all(
      Array.from({ length: opts.concurrency ?? 5 }, async () => {
        for (let id = queue.shift(); id !== undefined && !result.error; id = queue.shift()) {
          try {
            answers.push({ id, price: await source.vendorSellPrice(id) });
          } catch (err) {
            result.error = err instanceof Error ? err.message : String(err);
          }
        }
      }),
    );
    const checkedAt = now();
    await db.transaction(async (tx) => {
      for (const a of answers) {
        // An item the source has dropped keeps its last known price.
        await tx
          .update(items)
          .set(a.price === null ? { vendorCheckedAt: checkedAt } : { vendorSellCopper: a.price, vendorSellSource: source.id, vendorCheckedAt: checkedAt })
          .where(eq(items.id, a.id));
      }
    });
    result.checked += answers.length;
    result.known += answers.filter((a) => a.price !== null).length;
    result.remaining -= answers.length;
  }
  return result;
}
