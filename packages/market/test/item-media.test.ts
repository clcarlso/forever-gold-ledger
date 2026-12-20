import { describe, expect, it } from "vitest";
import { BlizzardItemMediaClient, ItemIconCache, parseItemMedia, type ItemIconSource } from "@fgl/market";

const ICON = "https://render.worldofwarcraft.com/classic-us/icons/56/inv_ingot_02.jpg";

function fakeFetch(answers: Record<string, number>) {
  const calls: string[] = [];
  const f = (async (input: string | URL) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    if (url.hostname === "oauth.battle.net") return Response.json({ access_token: "t", expires_in: 3600 });
    const status = answers[url.searchParams.get("namespace") ?? ""] ?? 404;
    if (status !== 200) return new Response("", { status });
    return Response.json({ id: 2840, assets: [{ key: "icon", value: ICON, file_data_id: 133217 }] });
  }) as typeof fetch;
  return { f, calls };
}

function client(f: typeof fetch) {
  return new BlizzardItemMediaClient({
    clientId: "id",
    clientSecret: "secret",
    apiHost: "https://us.api.blizzard.com",
    oauthUrl: "https://oauth.battle.net/token",
    namespaces: ["static-forever-us", "static-classic1x-us"],
    locale: "en_US",
    fetch: f,
  });
}

describe("item media", () => {
  it("reads the icon asset", () => {
    expect(parseItemMedia({ assets: [{ key: "icon", value: ICON }] })).toBe(ICON);
    expect(parseItemMedia({ assets: [{ key: "icon", value: "http://insecure/x.jpg" }] })).toBeNull();
    expect(parseItemMedia({})).toBeNull();
  });

  it("falls back to the next namespace on 404 and then asks that one first", async () => {
    const { f, calls } = fakeFetch({ "static-classic1x-us": 200 });
    const c = client(f);
    expect(await c.iconUrl(2840)).toBe(ICON);
    expect(calls.filter((u) => u.startsWith("/data/wow/media/item/2840"))).toHaveLength(2);
    calls.length = 0;
    expect(await c.iconUrl(2840)).toBe(ICON);
    expect(calls).toEqual(["/data/wow/media/item/2840?namespace=static-classic1x-us&locale=en_US"]);
  });

  it("returns null when no namespace knows the item, and throws on server errors", async () => {
    expect(await client(fakeFetch({}).f).iconUrl(1)).toBeNull();
    await expect(client(fakeFetch({ "static-forever-us": 503 }).f).iconUrl(1)).rejects.toThrow(/503/);
  });
});

describe("icon cache", () => {
  it("asks once per item, shares in-flight asks, and retries a miss later", async () => {
    let now = 0;
    const asked: number[] = [];
    const source: ItemIconSource = { iconUrl: async (id) => (asked.push(id), id === 1 ? ICON : null) };
    const cache = new ItemIconCache(source, { now: () => new Date(now), retryAfterMs: 1000 });
    const [a, b] = await Promise.all([cache.iconUrl(1), cache.iconUrl(1)]);
    expect([a, b]).toEqual([ICON, ICON]);
    expect(await cache.iconUrl(1)).toBe(ICON);
    expect(await cache.iconUrl(2)).toBeNull();
    expect(await cache.iconUrl(2)).toBeNull();
    expect(asked).toEqual([1, 2]);
    now = 2000;
    await cache.iconUrl(2);
    expect(asked).toEqual([1, 2, 2]);
  });

  it("turns errors into null and gives up waiting without dropping the fetch", async () => {
    const errors: number[] = [];
    const failing = new ItemIconCache({ iconUrl: async () => { throw new Error("down"); } }, { onError: (id) => errors.push(id) });
    expect(await failing.iconUrl(5)).toBeNull();
    expect(errors).toEqual([5]);

    let release!: (v: string) => void;
    const slow = new ItemIconCache({ iconUrl: () => new Promise<string>((r) => (release = r)) });
    expect(await slow.within(7, 10)).toBeNull();
    release(ICON);
    await new Promise((r) => setTimeout(r, 0));
    expect(slow.peek(7)).toBe(ICON);
    expect(await slow.within(7, 10)).toBe(ICON);
  });
});
