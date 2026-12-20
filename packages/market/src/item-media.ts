import { ProviderError } from "./types";

/**
 * Item icons from Blizzard's item media API: /data/wow/media/item/{id}.
 *
 * The answer looks like
 *   { "assets": [{ "key": "icon", "value": "https://render.worldofwarcraft.com/…/icons/56/inv_ore_copper_01.jpg" }], "id": 2770 }
 *
 * The static namespace WoW: Forever answers is not documented, so several are
 * tried in order and the first one that knows the item wins (item ids and
 * icons are shared with Classic). Icons never change, so a found URL is kept
 * for the life of the process; a miss is retried after a while.
 */
export interface ItemIconSource {
  /** Icon URL for the item, or null when there is none (or it isn't known yet). */
  iconUrl(itemId: number): Promise<string | null>;
}

export interface BlizzardItemMediaConfig {
  clientId: string;
  clientSecret: string;
  apiHost: string;
  oauthUrl: string;
  /** Static namespaces to try, in order, e.g. ["static-forever-us", "static-classic1x-us"]. */
  namespaces: string[];
  locale: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

export const DEFAULT_ITEM_MEDIA_NAMESPACES = ["static-forever-us", "static-classic1x-us", "static-classic-us"];

/** The "icon" asset of an item media answer, if any (https only). */
export function parseItemMedia(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const assets = (body as { assets?: unknown }).assets;
  if (!Array.isArray(assets)) return null;
  for (const a of assets) {
    if (a && typeof a === "object" && (a as { key?: unknown }).key === "icon") {
      const value = (a as { value?: unknown }).value;
      if (typeof value === "string" && value.startsWith("https://")) return value;
    }
  }
  return null;
}

/** Reads item icons with the app's own token (client credentials). */
export class BlizzardItemMediaClient implements ItemIconSource {
  private token: { value: string; expiresAt: number } | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  /** The namespace that last answered, tried first next time. */
  private preferred = 0;

  constructor(private readonly cfg: BlizzardItemMediaConfig) {
    this.fetchImpl = cfg.fetch ?? fetch;
    this.now = cfg.now ?? (() => new Date());
    if (!cfg.namespaces.length) throw new Error("BlizzardItemMediaClient needs at least one namespace");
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
    if (!res.ok) throw new ProviderError(`Battle.net token request failed (${res.status})`, "blizzard", res.status >= 500);
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") throw new ProviderError("Battle.net token response had no token", "blizzard", false);
    const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
    this.token = { value: body.access_token, expiresAt: this.now().getTime() + expiresIn * 1000 };
    return body.access_token;
  }

  async iconUrl(itemId: number): Promise<string | null> {
    const token = await this.accessToken();
    const order = [this.preferred, ...this.cfg.namespaces.map((_, i) => i).filter((i) => i !== this.preferred)];
    for (const i of order) {
      const url = new URL(`/data/wow/media/item/${itemId}`, this.cfg.apiHost);
      url.searchParams.set("namespace", this.cfg.namespaces[i]!);
      url.searchParams.set("locale", this.cfg.locale);
      const res = await this.fetchImpl(url.toString(), { headers: { authorization: `Bearer ${token}` } });
      // 404: this namespace doesn't know the item (or doesn't exist); try the next one.
      if (res.status === 404) continue;
      if (!res.ok) throw new ProviderError(`Battle.net returned ${res.status}`, "blizzard", res.status === 429 || res.status >= 500);
      const icon = parseItemMedia(await res.json());
      if (icon) {
        this.preferred = i;
        return icon;
      }
    }
    return null;
  }
}

export interface ItemIconCacheOptions {
  /** How long a miss or an error is remembered before asking again. Default 1 hour. */
  retryAfterMs?: number;
  /** Most items kept. Default 20,000 (the whole catalog is ~7,400). */
  maxEntries?: number;
  now?: () => Date;
  onError?: (itemId: number, err: unknown) => void;
}

/**
 * Remembers icon URLs so each item is asked for once. Concurrent asks for the
 * same item share one request. `lookup` never throws: a failure is null.
 */
export class ItemIconCache implements ItemIconSource {
  private readonly found = new Map<number, string>();
  private readonly missedAt = new Map<number, number>();
  private readonly pending = new Map<number, Promise<string | null>>();
  private readonly retryAfterMs: number;
  private readonly maxEntries: number;
  private readonly now: () => Date;

  constructor(
    private readonly source: ItemIconSource,
    private readonly opts: ItemIconCacheOptions = {},
  ) {
    this.retryAfterMs = opts.retryAfterMs ?? 3600_000;
    this.maxEntries = opts.maxEntries ?? 20_000;
    this.now = opts.now ?? (() => new Date());
  }

  /** The cached URL, without asking Blizzard. */
  peek(itemId: number): string | null {
    return this.found.get(itemId) ?? null;
  }

  iconUrl(itemId: number): Promise<string | null> {
    const hit = this.found.get(itemId);
    if (hit) return Promise.resolve(hit);
    const missed = this.missedAt.get(itemId);
    if (missed !== undefined && this.now().getTime() - missed < this.retryAfterMs) return Promise.resolve(null);
    const inFlight = this.pending.get(itemId);
    if (inFlight) return inFlight;
    const p = this.source
      .iconUrl(itemId)
      .catch((err) => {
        this.opts.onError?.(itemId, err);
        return null;
      })
      .then((url) => {
        this.pending.delete(itemId);
        if (url) {
          if (this.found.size >= this.maxEntries) this.found.delete(this.found.keys().next().value!);
          this.found.set(itemId, url);
          this.missedAt.delete(itemId);
        } else {
          this.missedAt.set(itemId, this.now().getTime());
        }
        return url;
      });
    this.pending.set(itemId, p);
    return p;
  }

  /**
   * The icon if it arrives within `waitMs`, else null; the request keeps going
   * so the next reply has it. Keeps replies inside Discord's 3-second limit.
   */
  async within(itemId: number, waitMs: number): Promise<string | null> {
    const hit = this.peek(itemId);
    if (hit) return hit;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    try {
      return await Promise.race([this.iconUrl(itemId), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
