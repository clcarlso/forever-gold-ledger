import type { MarketIdentity, ProviderHealth } from "../types";
import { ProviderError } from "../types";
import type { ItemObservation } from "../observation";
import { cacheMaxAge, RateLimiter } from "./rate-limiter";
import { storeLimitSeconds, type ProviderPolicy } from "./policy";

export interface LiveMarket extends MarketIdentity {
  key: string;
  rulesetId: number;
}

export interface LiveProviderConfig {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** A provider queried when needed. Answers are cached in memory only, never stored. */
export interface LiveProvider {
  readonly policy: ProviderPolicy;
  readonly keyed: boolean;
  /** Supports the target market? (e.g. AuctionHouse.fyi is US only) */
  supports(market: LiveMarket): boolean;
  /** One call for every item in the market, when the provider offers it. */
  marketSummary?(market: LiveMarket): Promise<ItemObservation[]>;
  items(market: LiveMarket, itemIds: number[]): Promise<ItemObservation[]>;
  health(): Promise<ProviderHealth>;
  /** Batch mode: minutes between scheduled refreshes; commands read the last batch in between. */
  readonly batchEveryMinutes?: number;
  refreshBatch?(market: LiveMarket, itemIds: number[]): Promise<{ requested: number; priced: number; dropped: number; calls: number }>;
}

export class RateLimitedError extends ProviderError {
  constructor(provider: string) {
    super(`${provider}: our request budget for this provider is used up; using cached or other sources.`, provider, true);
    this.name = "RateLimitedError";
  }
}

interface CacheEntry {
  expiresAt: number;
  body: unknown;
  headers: Headers;
}

/**
 * Shared plumbing: our own rate limiter (stays under the published limits),
 * Retry-After handling, and an in-memory cache that never outlives the
 * provider's Cache-Control or its retention policy.
 */
export abstract class BaseLiveProvider implements LiveProvider {
  abstract readonly policy: ProviderPolicy;
  protected readonly fetchImpl: typeof fetch;
  protected readonly now: () => Date;
  private limiter: RateLimiter | null = null;
  private cache = new Map<string, CacheEntry>();
  private blockedUntil = 0;

  constructor(protected readonly cfg: LiveProviderConfig = {}) {
    this.fetchImpl = cfg.fetch ?? fetch;
    this.now = cfg.now ?? (() => new Date());
  }

  get keyed(): boolean {
    return !!this.cfg.apiKey;
  }

  abstract supports(market: LiveMarket): boolean;
  abstract items(market: LiveMarket, itemIds: number[]): Promise<ItemObservation[]>;

  protected abstract baseUrl(): string;
  /** Headers every request carries (e.g. a User-Agent a provider asks for). */
  protected extraHeaders(): Record<string, string> {
    return {};
  }
  protected authHeaders(): Record<string, string> {
    return this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {};
  }

  private rateLimiter(): RateLimiter {
    if (!this.limiter) {
      const limit = this.keyed && this.policy.keyedRateLimit ? this.policy.keyedRateLimit : this.policy.rateLimit;
      this.limiter = new RateLimiter(limit, () => this.now().getTime());
    }
    return this.limiter;
  }

  /** Drop cache entries past their expiry (also called before every read). */
  purgeCache(): number {
    const t = this.now().getTime();
    let n = 0;
    for (const [k, v] of this.cache) {
      if (v.expiresAt <= t) {
        this.cache.delete(k);
        n++;
      }
    }
    return n;
  }

  cacheSize(): number {
    return this.cache.size;
  }

  /** `bypassCache`: always ask the provider and keep nothing (for callers that hold their own copy). */
  protected async get(path: string, as: "json" | "text" = "json", opts: { bypassCache?: boolean } = {}): Promise<{ body: unknown; headers: Headers }> {
    const url = new URL(path, this.baseUrl()).toString();
    this.purgeCache();
    const hit = opts.bypassCache ? undefined : this.cache.get(url);
    if (hit) return { body: hit.body, headers: hit.headers };
    const t = this.now().getTime();
    if (t < this.blockedUntil || !this.rateLimiter().tryAcquire()) throw new RateLimitedError(this.policy.label);
    const res = await this.fetchImpl(url, { headers: { accept: as === "json" ? "application/json" : "text/plain", ...this.extraHeaders(), ...this.authHeaders() } });
    if (res.status === 429 || res.status === 503) {
      const retry = Number(res.headers.get("retry-after") ?? "60");
      this.blockedUntil = t + (Number.isFinite(retry) ? retry : 60) * 1000;
      throw new ProviderError(`${this.policy.label} is busy (${res.status}); backing off`, this.policy.id, true);
    }
    if (!res.ok) throw new ProviderError(`${this.policy.label} returned ${res.status}`, this.policy.id, res.status >= 500);
    const body = as === "json" ? await res.json() : await res.text();
    const headerAge = cacheMaxAge(res.headers.get("cache-control"));
    const keepSeconds = Math.min(headerAge ?? storeLimitSeconds(this.policy), storeLimitSeconds(this.policy));
    if (keepSeconds > 0 && !opts.bypassCache) this.cache.set(url, { expiresAt: t + keepSeconds * 1000, body, headers: res.headers });
    return { body, headers: res.headers };
  }

  async health(): Promise<ProviderHealth> {
    return { ok: true, detail: `${this.keyed ? "key configured" : "no key (free tier)"}` };
  }

  protected attribution(url?: string): ItemObservation["attribution"] {
    const a = this.policy.attribution;
    return a.text ? { text: a.text, url: url ?? a.url, nofollow: a.nofollow } : null;
  }
}

export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
export const int = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};
/** Accept ISO strings, epoch seconds or epoch milliseconds. */
export function toDate(v: unknown): Date | null {
  if (typeof v === "string" && Number.isNaN(Number(v))) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const n = num(v);
  if (n === null) return null;
  return new Date(n < 1e12 ? n * 1000 : n);
}
