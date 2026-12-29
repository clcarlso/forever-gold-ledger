import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { items, openMigratedDb, type DbHandle } from "@fgl/db";
import { BlizzardVendorPrices, getItem, parseVendorSellPrice, syncVendorPrices, writeCatalog, type VendorPriceSource } from "@fgl/market";

let h: DbHandle;
beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  await h.db.insert(items).values([1, 2, 3].map((id) => ({ id, name: `Thing ${id}`, vendorSellCopper: 99 })));
});
afterAll(() => h.close());

describe("vendor prices", () => {
  it("reads sell_price and takes the lower when the tooltip disagrees", () => {
    expect(parseVendorSellPrice({ sell_price: 13 })).toBe(13);
    expect(parseVendorSellPrice({ sell_price: 500, preview_item: { sell_price: { value: 120 } } })).toBe(120);
    expect(parseVendorSellPrice({ sell_price: 0 })).toBe(0);
    expect(parseVendorSellPrice({ name: "x" })).toBeNull();
  });

  it("asks Forever's item data with one token, and a missing item is null", async () => {
    const calls: string[] = [];
    const f = (async (input: string | URL) => {
      const url = new URL(String(input));
      calls.push(url.pathname + url.search);
      if (url.hostname === "oauth.battle.net") return Response.json({ access_token: "t", expires_in: 3600 });
      if (url.pathname.endsWith("/720")) return new Response("", { status: 404 });
      if (url.pathname.endsWith("/5")) return new Response("", { status: 429 });
      return Response.json({ sell_price: 13 });
    }) as typeof fetch;
    const c = new BlizzardVendorPrices({ clientId: "a", clientSecret: "b", apiHost: "https://us.api.blizzard.com", oauthUrl: "https://oauth.battle.net/token", namespace: "static-forever-us", locale: "en_US", fetch: f });
    expect(await c.vendorSellPrice(2589)).toBe(13);
    expect(await c.vendorSellPrice(720)).toBeNull();
    await expect(c.vendorSellPrice(5)).rejects.toThrow(/429/);
    expect(calls.filter((u) => u.startsWith("/token"))).toHaveLength(1);
    expect(calls).toContain("/data/wow/item/2589?namespace=static-forever-us&locale=en_US");
  });

  it("stores answers, resumes after an error, and a catalog refresh keeps only real prices", async () => {
    const asked: number[] = [];
    let down = true;
    const source: VendorPriceSource = {
      id: "blizzard",
      vendorSellPrice: async (id) => {
        asked.push(id);
        if (id === 3 && down) throw new Error("Battle.net returned 503");
        return id === 1 ? 13 : null;
      },
    };
    expect(await syncVendorPrices(h.db, source, { concurrency: 1 })).toEqual({ checked: 2, known: 1, remaining: 1, error: "Battle.net returned 503" });
    down = false;
    asked.length = 0;
    expect(await syncVendorPrices(h.db, source)).toMatchObject({ checked: 1, remaining: 0 });
    expect(asked).toEqual([3]); // the answered ones are not asked again

    await writeCatalog(h.db, [1, 2].map((id) => ({ id, name: `Thing ${id}`, category: "other" as const, stackSize: 20 })), []);
    expect((await getItem(h.db, 1))?.vendorSellCopper).toBe(13);
    expect((await getItem(h.db, 2))?.vendorSellCopper).toBe(0); // sample price, never confirmed
  });
});
