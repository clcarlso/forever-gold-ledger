import { ProviderError } from "./types";

export interface BlizzardStaticConfig {
  clientId: string;
  clientSecret: string;
  apiHost: string;
  oauthUrl: string;
  /** Static namespace, e.g. static-forever-us. */
  namespace: string;
  locale: string;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Waits between tries (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
}

/** Game data (items, quests) from Blizzard's static namespace with the app's own token. */
export class BlizzardStaticClient {
  private token: { value: string; expiresAt: number } | null = null;
  private asking: Promise<string> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly cfg: BlizzardStaticConfig) {
    this.fetchImpl = cfg.fetch ?? fetch;
    this.now = cfg.now ?? (() => new Date());
    this.sleep = cfg.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now().getTime() + 60_000) return Promise.resolve(this.token.value);
    // Parallel reads share one token request.
    this.asking ??= this.requestToken().finally(() => {
      this.asking = null;
    });
    return this.asking;
  }

  private async requestToken(): Promise<string> {
    const res = await this.fetchImpl(this.cfg.oauthUrl, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new ProviderError(`Battle.net token request failed (${res.status})`, "blizzard", res.status >= 500);
    const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") throw new ProviderError("Battle.net token response had no token", "blizzard", false);
    const expiresIn = typeof body.expires_in === "number" ? body.expires_in : 3600;
    this.token = { value: body.access_token, expiresAt: this.now().getTime() + expiresIn * 1000 };
    return body.access_token;
  }

  /** The answer, or null when Blizzard doesn't know it (404). Tries again when told to slow down. */
  async get(path: string, tries = 4): Promise<unknown> {
    const url = new URL(path, this.cfg.apiHost);
    url.searchParams.set("namespace", this.cfg.namespace);
    url.searchParams.set("locale", this.cfg.locale);
    for (let n = 1; ; n++) {
      const res = await this.fetchImpl(url.toString(), { headers: { authorization: `Bearer ${await this.accessToken()}` }, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return res.json();
      if (res.status === 404) return null;
      const again = res.status === 429 || res.status >= 500;
      if (!again || n >= tries) throw new ProviderError(`Battle.net returned ${res.status}`, "blizzard", again);
      await this.sleep(500 * 2 ** n);
    }
  }
}

/** Run `work` over `items`, at most `limit` at a time. Results keep the order of `items`. */
export async function inParallel<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await work(items[i]!);
      }
    }),
  );
  return out;
}
