import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NORMAL_HORDE_US } from "@fgl/core";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import {
  BlizzardAdapter,
  FixtureAdapter,
  MarketService,
  MarketValidationError,
  countSnapshots,
  ensureMarket,
  findMissingHours,
  ingestSnapshot,
  loadFixture,
  normalizeBlizzardAuctions,
  purgeExpiredSnapshots,
  rankItems,
  resolveItem,
  searchItems,
  seedFromFixture,
  type NormalizedSnapshot,
} from "@fgl/market";

let h: DbHandle;
const observedAt = new Date("2026-12-20T06:03:00Z");

beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  await seedFromFixture(h.db, new FixtureAdapter());
});
afterAll(() => h.close());

describe("fixture", () => {
  it("loads and validates cross-references", () => {
    const f = loadFixture();
    expect(f.items.find((i) => i.name === "Copper Bar")?.id).toBe(2840);
    expect(f.meta.description).toMatch(/ILLUSTRATIVE/);
  });
});

describe("item search (MKT-02)", () => {
  it("finds Copper Bar and its canonical ID by name, alias or ID", async () => {
    for (const q of ["Copper Bar", "copper bar", "cu bar", "2840"]) {
      const r = await resolveItem(h.db, q);
      expect(r.kind).toBe("found");
      if (r.kind === "found") expect(r.item).toMatchObject({ id: 2840, name: "Copper Bar" });
    }
  });
  it("asks the player to choose when a name is ambiguous", async () => {
    const r = await resolveItem(h.db, "bar");
    expect(r.kind).toBe("ambiguous");
    if (r.kind === "ambiguous") expect(r.options.map((o) => o.name)).toContain("Copper Bar");
    expect((await resolveItem(h.db, "nonexistent thing")).kind).toBe("not-found");
  });
  it("forgives typos, missing words and word order", async () => {
    for (const q of ["coper bar", "copper br", "bar copper", "COPPER-BAR"]) {
      expect((await rankItems(h.db, q))[0]?.item.name).toBe("Copper Bar");
    }
    expect((await rankItems(h.db, "Copper Bar"))[0]?.score).toBe(100);
    expect(await rankItems(h.db, "zzzz qqqq")).toEqual([]);
    expect((await searchItems(h.db, "coper", 5)).map((r) => r.name)).toContain("Copper Bar");
  });
  it("treats LIKE wildcards as plain text", async () => {
    expect((await resolveItem(h.db, "%")).kind).toBe("not-found");
  });
});

describe("ingestion and freshness (MKT-01, MKT-06)", () => {
  it("ignores a duplicate snapshot", async () => {
    const market = await ensureMarket(h.db, NORMAL_HORDE_US);
    const before = await countSnapshots(h.db, market.id);
    const adapter = new FixtureAdapter();
    const r = await ingestSnapshot(h.db, market, await adapter.fetchSnapshot(adapter.market), 30);
    expect(r.status).toBe("duplicate");
    expect(await countSnapshots(h.db, market.id)).toBe(before);
  });

  it("rejects snapshots for another faction, ruleset or house", async () => {
    const market = await ensureMarket(h.db, NORMAL_HORDE_US);
    const base: NormalizedSnapshot = {
      provider: "test",
      market: { region: "us", faction: "alliance", ruleset: "normal", houseId: 114, namespace: "dynamic-forever-us" },
      observedAt,
      fetchedAt: observedAt,
      schemaVersion: 1,
      listings: [],
    };
    await expect(ingestSnapshot(h.db, market, base, 30)).rejects.toThrow(MarketValidationError);
    await expect(ingestSnapshot(h.db, market, { ...base, market: { ...base.market, faction: "horde", ruleset: "pvp" } }, 30)).rejects.toThrow(MarketValidationError);
    await expect(ingestSnapshot(h.db, market, { ...base, market: { ...base.market, faction: "horde", houseId: 2 } }, 30)).rejects.toThrow(MarketValidationError);
  });

  it("drops duplicate auction ids and invalid quantities but keeps bid-only rows out of prices", async () => {
    const market = await ensureMarket(h.db, NORMAL_HORDE_US);
    const snap: NormalizedSnapshot = {
      provider: "test",
      market: { region: "us", faction: "horde", ruleset: "normal", houseId: 114, namespace: "dynamic-forever-us" },
      observedAt: new Date("2026-12-19T00:00:00Z"),
      fetchedAt: new Date("2026-12-19T00:00:00Z"),
      schemaVersion: 1,
      listings: [
        { auctionId: "a", itemId: 2840, variant: "", unitPrice: 100, bid: null, quantity: 5 },
        { auctionId: "a", itemId: 2840, variant: "", unitPrice: 100, bid: null, quantity: 5 },
        { auctionId: "b", itemId: 2840, variant: "", unitPrice: null, bid: 10, quantity: 5 },
        { auctionId: "c", itemId: 2840, variant: "", unitPrice: 100, bid: null, quantity: 0 },
      ],
    };
    const r = await ingestSnapshot(h.db, market, snap, 30);
    expect(r).toMatchObject({ status: "ingested", listings: 2, items: 1, skipped: 2 });
  });

  it("reports stale data and blocks recommendations; missing hours are flagged", async () => {
    const svc = new MarketService(h.db, { adapter: new FixtureAdapter() });
    const fresh = await svc.context(new Date(observedAt.getTime() + 30 * 60_000));
    expect(fresh.freshness.status).toBe("fresh");
    const stale = await svc.context(new Date(observedAt.getTime() + 5 * 3600_000));
    expect(stale.freshness.status).toBe("stale");
    expect(stale.freshness.actionable).toBe(false);
    const market = await ensureMarket(h.db, NORMAL_HORDE_US);
    const gaps = await findMissingHours(h.db, market.id, new Date(observedAt.getTime() - 3 * 3600_000), new Date(observedAt.getTime() + 6 * 3600_000));
    expect(gaps.length).toBeGreaterThanOrEqual(5);
  });

  it("records provider failures in job_runs without throwing", async () => {
    const svc = new MarketService(h.db, { adapter: new FixtureAdapter({ failWith: "provider down" }) });
    const r = await svc.refresh(new Date());
    expect(r.error).toBe("provider down");
    const ctx = await svc.context(new Date());
    expect(ctx.health.ok).toBe(false);
  });

  it("purges provider data past its TTL", async () => {
    const market = await ensureMarket(h.db, NORMAL_HORDE_US);
    const before = await countSnapshots(h.db, market.id);
    const purged = await purgeExpiredSnapshots(h.db, new Date(observedAt.getTime() + 31 * 86_400_000));
    expect(purged).toBeGreaterThan(0);
    expect(await countSnapshots(h.db, market.id)).toBe(before - purged);
  });
});

describe("Blizzard adapter (offline)", () => {
  const payload = {
    auctions: [
      { id: 1, item: { id: 2840 }, quantity: 20, unit_price: 140, time_left: "LONG" },
      { id: 2, item: { id: 900001, rand: -19 }, quantity: 1, buyout: 3_700_000, bid: 3_500_000, time_left: "SHORT" },
      { id: 3, item: { id: 2589 }, quantity: 3, buyout: 100, time_left: "MEDIUM" },
      { id: 4, item: { id: 2589 }, quantity: 3, bid: 50, time_left: "MEDIUM" },
      { id: 5, item: { id: -1 }, quantity: 3 },
    ],
  };

  it("normalizes unit prices, variants and bid-only listings", () => {
    const { listings, rejected } = normalizeBlizzardAuctions(payload);
    expect(rejected).toBe(1);
    expect(listings.find((l) => l.auctionId === "1")).toMatchObject({ unitPrice: 140, variant: "", quantity: 20 });
    expect(listings.find((l) => l.auctionId === "2")).toMatchObject({ unitPrice: 3_700_000, variant: '[["rand",-19]]' });
    expect(listings.find((l) => l.auctionId === "3")!.unitPrice).toBe(34); // ceil(100/3)
    expect(listings.find((l) => l.auctionId === "4")!.unitPrice).toBeNull();
  });

  it("authenticates with client credentials and builds the configured URL, without network", async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).includes("oauth")) {
        expect((init?.headers as Record<string, string>).authorization).toMatch(/^Basic /);
        return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }), { status: 200 });
      }
      // Shapes as WoW: Forever answers them: gear on the house route (buyout), stackables on /commodities (unit_price).
      if (String(url).includes("/commodities")) {
        return new Response(JSON.stringify({ auctions: [payload.auctions[0], { id: 6, item: { id: 2840 }, quantity: 5, unit_price: 150, time_left: "LONG" }] }), { status: 200, headers: { "last-modified": "Sun, 20 Dec 2026 06:02:00 GMT" } });
      }
      return new Response(JSON.stringify({ auctions: payload.auctions.slice(1) }), { status: 200, headers: { "last-modified": "Sun, 20 Dec 2026 06:03:00 GMT" } });
    }) as typeof fetch;
    const adapter = new BlizzardAdapter({
      clientId: "id",
      clientSecret: "secret",
      apiHost: "https://us.api.blizzard.com",
      oauthUrl: "https://oauth.battle.net/token",
      auctionsPath: "/data/wow/ruleset/{rulesetId}/auctions/{houseId}",
      namespace: "dynamic-forever-us",
      locale: "en_US",
      fetch: fakeFetch,
    });
    const snap = await adapter.fetchSnapshot({ region: "us", faction: "horde", ruleset: "normal", rulesetId: 2, houseId: 114, namespace: "dynamic-forever-us" });
    expect(calls.slice(1)).toEqual([
      "https://us.api.blizzard.com/data/wow/ruleset/2/auctions/114?namespace=dynamic-forever-us&locale=en_US",
      "https://us.api.blizzard.com/data/wow/ruleset/2/auctions/114/commodities?namespace=dynamic-forever-us&locale=en_US",
    ]);
    // Dated by the older of the two answers.
    expect(snap.observedAt.toISOString()).toBe("2026-12-20T06:02:00.000Z");
    // 3 house listings + 2 commodities, merged into one book.
    expect(snap.listings).toHaveLength(5);
    expect(snap.listings.filter((l) => l.itemId === 2840).map((l) => l.unitPrice)).toEqual([140, 150]);
    await expect(adapter.fetchSnapshot({ region: "us", faction: "horde", ruleset: "normal", houseId: 114, namespace: "dynamic-classic-us" })).rejects.toThrow(/Namespace/);
  });

  it("does not retry client errors", async () => {
    let n = 0;
    const fakeFetch = (async (url: string | URL) => {
      if (String(url).includes("oauth")) return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
      n++;
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    const adapter = new BlizzardAdapter({ clientId: "a", clientSecret: "b", apiHost: "https://x", oauthUrl: "https://x/oauth", auctionsPath: "/a/{houseId}", namespace: "dynamic-forever-us", locale: "en_US", fetch: fakeFetch });
    await expect(adapter.fetchSnapshot({ region: "us", faction: "horde", ruleset: "normal", houseId: 114, namespace: "dynamic-forever-us" })).rejects.toThrow(/404/);
    expect(n).toBe(1);
  });

  it("skips commodities when the path is set empty", async () => {
    const urls: string[] = [];
    const fakeFetch = (async (url: string | URL) => {
      if (String(url).includes("oauth")) return new Response(JSON.stringify({ access_token: "t", expires_in: 3600 }));
      urls.push(String(url));
      return new Response(JSON.stringify(payload));
    }) as typeof fetch;
    const adapter = new BlizzardAdapter({ clientId: "a", clientSecret: "b", apiHost: "https://x", oauthUrl: "https://x/oauth", auctionsPath: "/a/{houseId}", commoditiesPath: "", namespace: "dynamic-forever-us", locale: "en_US", fetch: fakeFetch });
    await adapter.fetchSnapshot({ region: "us", faction: "horde", ruleset: "normal", houseId: 114, namespace: "dynamic-forever-us" });
    expect(urls).toEqual(["https://x/a/114?namespace=dynamic-forever-us&locale=en_US"]);
  });
});
