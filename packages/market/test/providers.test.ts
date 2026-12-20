import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NORMAL_HORDE_US } from "@fgl/core";
import { openMigratedDb, type DbHandle, sourceSnapshots } from "@fgl/db";
import {
  AhledgerProvider,
  AhpriceProvider,
  AuctionhouseFyiProvider,
  AuctionhouseTkProvider,
  FixtureAdapter,
  MarketService,
  MarketValidationError,
  PROVIDER_POLICIES,
  RateLimiter,
  ReliabilityTracker,
  cacheMaxAge,
  crossCheck,
  ensureMarket,
  ingestSnapshot,
  parseAhledgerPrice,
  parseAhledgerPriceTable,
  parseAhpricePrices,
  parseFyiPrice,
  policyFor,
  retentionDays,
  seedFromFixture,
  selectObservation,
  type ItemObservation,
  type LiveMarket,
  type ProviderId,
  UmbralMarketProvider,
  UMBRAL_USER_AGENT,
  findUmbralHouse,
  parseUmbralItem,
  parseUmbralItems,
} from "@fgl/market";

// Synthetic payloads written from each provider's documented format (not captured responses).
const now = new Date("2026-12-20T13:00:00Z");
const market: LiveMarket = { region: "us", faction: "horde", ruleset: "normal", houseId: 114, namespace: "dynamic-forever-us", key: "us-normal-horde", rulesetId: 2 };
const unix = Math.floor(now.getTime() / 1000) - 600;
const PRICE_TABLE = [`AHL1|forever.normal.horde.us|${unix}|3`, "2840:180:150:420:185:190:140:230:1235", "3575:410:395:60:422:430:300:520:85:999:extra", "2589::::::::"].join("\n");

function fakeFetch(routes: Record<string, { body: string; headers?: Record<string, string>; status?: number }>, log: { url: string; auth?: string }[] = []) {
  return (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    log.push({ url: u, auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    const key = Object.keys(routes).find((k) => u.includes(k));
    if (!key) return new Response("not found", { status: 404 });
    const r = routes[key]!;
    return new Response(r.body, { status: r.status ?? 200, headers: r.headers });
  }) as typeof fetch;
}

const obs = (o: Partial<ItemObservation> & Pick<ItemObservation, "provider" | "lineage">): ItemObservation => ({
  itemId: 2840,
  marketKey: "us-normal-horde",
  observedAt: new Date(now.getTime() - 10 * 60_000),
  fetchedAt: now,
  minUnitPrice: 150,
  quantity: 100,
  typicalPrice: 180,
  typicalLow: null,
  typicalHigh: null,
  soldPerDay: null,
  samples: null,
  book: null,
  history: null,
  attribution: null,
  ...o,
});

describe("provider policies", () => {
  it("records the researched limits", () => {
    expect(PROVIDER_POLICIES.ahledger).toMatchObject({ mode: "live", maxStoreSeconds: 60, archiveAllowed: false, modelTrainingAllowed: false });
    expect(PROVIDER_POLICIES.ahledger.attribution).toMatchObject({ required: true, nofollow: true });
    expect(PROVIDER_POLICIES.blizzard).toMatchObject({ mode: "snapshot", maxStoreSeconds: 30 * 86_400 });
    expect(PROVIDER_POLICIES["auctionhouse-tk"].lineage).toBe(PROVIDER_POLICIES.blizzard.lineage);
    expect(PROVIDER_POLICIES.ahprice.rateLimit).toEqual({ perHour: 10, perDay: 100 });
  });

  it("refuses to store live-only provider data and caps snapshot retention", () => {
    expect(() => retentionDays("ahledger", 30)).toThrow(MarketValidationError);
    expect(() => retentionDays("ahprice", 30)).toThrow(MarketValidationError);
    expect(retentionDays("blizzard", 90)).toBe(30);
    expect(retentionDays("unknown-test-provider", 5)).toBe(5);
  });
});

describe("AHledger parsing", () => {
  it("reads the price table by position, tolerating blanks and extra fields", () => {
    const rows = parseAhledgerPriceTable(PRICE_TABLE, "us-normal-horde", now, null);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ itemId: 2840, minUnitPrice: 150, quantity: 420, typicalPrice: 185, typicalLow: 140, typicalHigh: 230, soldPerDay: 123.5 });
    expect(rows[0]!.observedAt.getTime()).toBe(unix * 1000);
    expect(rows[1]).toMatchObject({ itemId: 3575, typicalPrice: 422, soldPerDay: 8.5 });
    expect(rows[2]).toMatchObject({ itemId: 2589, minUnitPrice: null, typicalPrice: null, soldPerDay: null });
    expect(() => parseAhledgerPriceTable("nope", "k", now, null)).toThrow(/header/);
  });

  it("reads single-item JSON, nested or flat, and treats an unscanned market as no data", () => {
    const flat = { observedAt: new Date(now.getTime() - 300_000).toISOString(), minBuyout: 151, median: 170, quantity: 400, median7d: 182, series: [{ t: unix, min: 149, median: 170, quantity: 390 }], sales: { estimatedPerDay: 120 } };
    expect(parseAhledgerPrice(flat, 2840, "k", now, null)).toMatchObject({ minUnitPrice: 151, typicalPrice: 182, soldPerDay: 120, samples: 1 });
    expect(parseAhledgerPrice({ latest: flat }, 2840, "k", now, null)?.minUnitPrice).toBe(151);
    expect(parseAhledgerPrice({ latest: null }, 2840, "k", now, null)).toBeNull();
  });
});

describe("AHPrice and AuctionHouse.fyi parsing", () => {
  it("reads AHPrice batch prices in copper", () => {
    const body = { items: [{ item_id: 2840, as_of: now.toISOString(), true_value_copper: 178, latest_floor_copper: 152, latest_floor_qty: 20, samples: 40, data_age_seconds: 1200 }] };
    const [o] = parseAhpricePrices(body, "k", now, null);
    expect(o).toMatchObject({ itemId: 2840, minUnitPrice: 152, typicalPrice: 178, quantity: null, samples: 40 });
    expect(o!.observedAt.getTime()).toBe(now.getTime() - 1_200_000);
  });

  it("reads AuctionHouse.fyi rows and day points", () => {
    const day = Math.floor(now.getTime() / 86_400_000);
    const body = { row: [153, 380, now.getTime() - 3_000_000], days: [[day - 2, 140, 175, 400], [day - 1, 145, 181, 410]], now: now.getTime(), live: false };
    const o = parseFyiPrice(body, 2840, "k", now, null)!;
    expect(o).toMatchObject({ minUnitPrice: 153, quantity: 380, typicalPrice: 178 });
    expect(o.history).toHaveLength(2);
    expect(parseFyiPrice({ row: null }, 2840, "k", now, null)).toBeNull();
  });
});

describe("live provider plumbing", () => {
  it("caps the cache at AHledger's 60 seconds even if a header says longer, and sends the key", async () => {
    let t = now.getTime();
    const log: { url: string; auth?: string }[] = [];
    const p = new AhledgerProvider({ apiKey: "ahlk_test", now: () => new Date(t), fetch: fakeFetch({ "/v1/pricetable/forever.normal.horde.us": { body: PRICE_TABLE, headers: { "cache-control": "public, max-age=3600" } } }, log) });
    await p.marketSummary(market);
    await p.marketSummary(market);
    expect(log).toHaveLength(1);
    expect(log[0]!.auth).toBe("Bearer ahlk_test");
    expect(p.cacheSize()).toBe(1);
    t += 61_000;
    expect(p.purgeCache()).toBe(1);
    await p.marketSummary(market);
    expect(log).toHaveLength(2);
  });

  it("stays under its own rate limit and honours Retry-After", async () => {
    const log: { url: string }[] = [];
    const p = new AhpriceProvider({ now: () => now, fetch: fakeFetch({ "/api/v1/prices": { body: JSON.stringify({ items: [] }), headers: { "cache-control": "no-store" } } }, log) });
    for (let i = 0; i < 10; i++) await p.items(market, [2840]);
    await expect(p.items(market, [2840])).rejects.toThrow(/budget/);
    expect(log).toHaveLength(10);

    const busy = new AuctionhouseFyiProvider({ now: () => now, fetch: fakeFetch({ "/api/v1/ah": { body: "slow down", status: 429, headers: { "retry-after": "120" } } }) });
    await expect(busy.items(market, [2840])).rejects.toThrow(/busy/);
    await expect(busy.items(market, [2840])).rejects.toThrow(/budget/);
  });

  it("builds the documented market ids and URLs", () => {
    expect(AhledgerProvider.marketId(market)).toBe("forever.normal.horde.us");
    expect(AhpriceProvider.realm(market)).toBe("us-normal-horde");
    expect(AuctionhouseFyiProvider.marketId(market)).toBe("forever.normal.horde.us");
    expect(AuctionhouseTkProvider.marketKey(market)).toBe("us-2-114");
    expect(new AuctionhouseFyiProvider().supports({ ...market, region: "eu" })).toBe(false);
  });

  it("sliding-window limiter and cache-control helper", () => {
    let t = 0;
    const l = new RateLimiter({ perMinute: 2 }, () => t);
    expect([l.tryAcquire(), l.tryAcquire(), l.tryAcquire()]).toEqual([true, true, false]);
    t += 60_001;
    expect(l.tryAcquire()).toBe(true);
    expect(cacheMaxAge("public, max-age=60")).toBe(60);
    expect(cacheMaxAge("private, no-store")).toBe(0);
    expect(cacheMaxAge(null)).toBeNull();
  });
});

describe("choosing between providers", () => {
  const policies = (id: ProviderId) => policyFor(id);
  const tracker = new ReliabilityTracker();
  const rel = (p: Parameters<typeof tracker.reliability>[0]) => tracker.reliability(p);

  it("picks the freshest reliable observation and never a stale one", () => {
    const blizzard = obs({ provider: "blizzard", lineage: "blizzard-api", observedAt: new Date(now.getTime() - 50 * 60_000), book: [{ unitPrice: 150, quantity: 100 }] });
    const ahl = obs({ provider: "ahledger", lineage: "player-scan:ahledger", observedAt: new Date(now.getTime() - 5 * 60_000) });
    const stale = obs({ provider: "ahprice", lineage: "player-scan:ahprice", observedAt: new Date(now.getTime() - 5 * 3600_000) });
    const sel = selectObservation({ observations: [blizzard, ahl, stale], policies, reliability: rel, now });
    expect(sel.chosen?.observation.provider).toBe("ahledger");
    expect(sel.assessed.find((a) => a.observation.provider === "ahprice")!.stale).toBe(true);
    // An executable quote needs an order book.
    expect(selectObservation({ observations: [blizzard, ahl], policies, reliability: rel, now, requireBook: true }).chosen?.observation.provider).toBe("blizzard");
  });

  it("drops an outlier when independent sources agree with each other", () => {
    const outlier = obs({ provider: "ahledger", lineage: "player-scan:ahledger", observedAt: new Date(now.getTime() - 2 * 60_000), minUnitPrice: 60, typicalPrice: 70 });
    const a = obs({ provider: "ahprice", lineage: "player-scan:ahprice", minUnitPrice: 150, observedAt: new Date(now.getTime() - 20 * 60_000) });
    const b = obs({ provider: "auctionhouse-fyi", lineage: "player-scan:auctionhouse-fyi", minUnitPrice: 155, observedAt: new Date(now.getTime() - 30 * 60_000) });
    const sel = selectObservation({ observations: [outlier, a, b], policies, reliability: rel, now });
    expect(sel.chosen?.observation.provider).not.toBe("ahledger");
    expect(sel.reason).toMatch(/disagreed/);
    expect(sel.crossCheck.agrees).toBe(false);
  });

  it("never prefers or cross-checks against fixture data when a real source has the item", () => {
    const fixture = obs({ provider: "fixture", lineage: "fixture", observedAt: new Date(now.getTime() - 60_000), book: [{ unitPrice: 90, quantity: 1 }], typicalPrice: 186 });
    const umbral = obs({ provider: "umbral-market", lineage: "blizzard-api", observedAt: new Date(now.getTime() - 70 * 60_000), typicalPrice: 171 });
    const sel = selectObservation({ observations: [fixture, umbral], policies, reliability: rel, now });
    expect(sel.chosen?.observation.provider).toBe("umbral-market");
    expect(sel.crossCheck.lineages).toBe(1);
    // Alone, or when a book is required and only the fixture has one, the fixture is still used.
    expect(selectObservation({ observations: [fixture], policies, reliability: rel, now }).chosen?.observation.provider).toBe("fixture");
    expect(selectObservation({ observations: [fixture, umbral], policies, reliability: rel, now, requireBook: true }).chosen?.observation.provider).toBe("fixture");
  });

  it("counts Blizzard and its mirrors as one independent source", () => {
    const cc = crossCheck([obs({ provider: "blizzard", lineage: "blizzard-api" }), obs({ provider: "auctionhouse-tk", lineage: "blizzard-api", minUnitPrice: 400 })]);
    expect(cc.lineages).toBe(1);
  });

  it("lowers reliability after failures", () => {
    const t = new ReliabilityTracker();
    const before = t.reliability(PROVIDER_POLICIES.ahledger);
    t.record("ahledger", false);
    t.record("ahledger", false);
    expect(t.reliability(PROVIDER_POLICIES.ahledger)).toBeLessThan(before);
  });
});

describe("market service with a live provider", () => {
  let h: DbHandle;
  const snapAt = new Date("2026-12-20T06:03:00Z");
  const clock = new Date(snapAt.getTime() + 20 * 60_000);
  const table = [`AHL1|forever.normal.horde.us|${Math.floor(clock.getTime() / 1000) - 300}|1`, "2840:180:150:420:185:190:140:230:1235"].join("\n");

  beforeAll(async () => {
    h = await openMigratedDb("pglite://memory");
    await seedFromFixture(h.db, new FixtureAdapter());
  });
  afterAll(() => h.close());

  it("cross-checks the stored book against AHledger without storing AHledger data", async () => {
    const ahl = new AhledgerProvider({
      now: () => clock,
      fetch: fakeFetch({
        "/v1/pricetable/": { body: table, headers: { "cache-control": "max-age=60" } },
        "/v1/prices/forever.normal.horde.us/2840": { body: JSON.stringify({ observedAt: new Date(clock.getTime() - 300_000).toISOString(), minBuyout: 95, median: 180, quantity: 390, median7d: 185 }) },
      }),
    });
    const svc = new MarketService(h.db, { adapter: new FixtureAdapter(), liveProviders: [ahl] });
    const ctx = await svc.context(clock);
    const sel = await svc.observeItem(ctx, 2840);
    expect(sel.observations.map((o) => o.provider).sort()).toEqual(["ahledger", "fixture"]);
    expect(sel.chosen?.observation.provider).toBe("ahledger");
    expect(sel.crossCheck.lineages).toBe(1); // fixture data is illustrative, so it never counts as a second source
    const lookup = await svc.lookup(ctx);
    expect(lookup.reference?.(2840)).toMatchObject({ typicalPrice: 185, soldPerDay: 123.5 });
    expect(lookup.referenceSources.map((p) => p.id)).toEqual(["ahledger"]);
    const rows = await h.db.select().from(sourceSnapshots);
    expect(rows.some((r) => r.provider === "ahledger")).toBe(false);
  });

  it("keeps working when a live provider fails", async () => {
    const broken = new AhledgerProvider({ now: () => clock, fetch: fakeFetch({}) });
    const svc = new MarketService(h.db, { adapter: new FixtureAdapter(), liveProviders: [broken] });
    const ctx = await svc.context(clock);
    const sel = await svc.observeItem(ctx, 2840);
    expect(sel.chosen?.observation.provider).toBe("fixture");
    expect(sel.errors[0]).toMatch(/AHledger/);
    const m = await ensureMarket(h.db, NORMAL_HORDE_US);
    await expect(
      ingestSnapshot(h.db, m, { provider: "ahledger", market: { region: "us", faction: "horde", ruleset: "normal", houseId: 114, namespace: "dynamic-forever-us" }, observedAt: clock, fetchedAt: clock, schemaVersion: 1, listings: [] }, 30),
    ).rejects.toThrow(/may not be stored/);
  });
});

// Umbral Market payloads trimmed from real answers fetched on 2026-12-20 (US, set B = PvE, Horde house 114).
describe("Umbral Market", () => {
  const ts = 1797782400;
  const HOUSES = {
    region: "us",
    default_set: "B",
    confirmed: false,
    sets: [
      { set: "A", ruleset: "pvp", label: "PvP", empty: false, houses: { alliance: 110, horde: 113, neutral: 116 } },
      { set: "B", ruleset: "normal", label: "PvE", empty: false, houses: { alliance: 111, horde: 114, neutral: 117 } },
      { set: "C", ruleset: null, label: "Reserved", empty: true, houses: { alliance: 112, horde: 115, neutral: 118 } },
    ],
    updated: ts,
    scanned: ts + 1943,
  };
  const row = { set: "B", label: "PvE", faction: "horde", house: 114, bkey: "", sfx: "", ts, scanned: ts + 1943, minp: 165, mkt: 171, med: 175, qty: 3682, n: 96 };
  const ITEM = {
    region: "us",
    item: { id: 2840, name: "Copper Bar" },
    prices: [{ ...row, set: "A", label: "PvP", house: 113, minp: 300 }, { ...row, faction: "alliance", house: 111, minp: 120 }, row],
    tsm: { sold_per_day: 2991.978 },
    credit: "Data by Umbral Market",
    url: "https://umbralmarket.com/forever/item/2840",
  };
  const ITEMS = {
    region: "us",
    set: "B",
    faction: "horde",
    house: 114,
    ts,
    scanned: ts + 1943,
    fields: ["id", "bkey", "sfx", "name", "q", "icon", "cls", "sub", "ilvl", "req", "minp", "mkt", "med", "qty", "n", "chg24", "inv", "sold_per_day", "sale_rate", "avg_sale"],
    rows: [
      [2840, "", "", "Copper Bar", 1, "inv_ingot_02", 7, 7, 10, 0, 165, 171, 175, 3682, 96, 0.0, 0, 2991.978, 0.891, 147],
      [35, "", "", "Bent Staff", 1, "inv_staff_08", 2, 10, 2, 1, 3599, 3673, 4200, 17, 17, -42.6, 17, 0.936, 0.312, 599],
      [15210, "b1", "", "Raider Shortsword", 2, "x", 2, 7, 20, 15, 9000, 9500, 9600, 2, 2, 0, 0, 1, 0.1, 9000],
      [15210, "b2", "", "Raider Shortsword", 2, "x", 2, 7, 20, 15, 8000, 8800, 9000, 3, 3, 0, 0, 1, 0.1, 8000],
    ],
  };

  it("finds Normal Horde US as set B, house 114, and skips empty sets", () => {
    expect(findUmbralHouse(HOUSES, market)).toEqual({ set: "B", faction: "horde", houseId: 114 });
    expect(findUmbralHouse(HOUSES, { ...market, ruleset: "hardcore" })).toBeNull();
  });

  it("reads our house from /item and ignores the others", () => {
    const o = parseUmbralItem(ITEM, 2840, { set: "B", faction: "horde", houseId: 114 }, "us-normal-horde", now, null)!;
    expect(o).toMatchObject({ provider: "umbral-market", lineage: "blizzard-api", minUnitPrice: 165, quantity: 3682, typicalPrice: 171, soldPerDay: null });
    expect(o.observedAt.getTime()).toBe(ts * 1000);
    expect(parseUmbralItem({ prices: [] }, 2840, { set: "B", faction: "horde", houseId: 114 }, "k", now, null)).toBeNull();
  });

  it("reads the whole-house /items table and folds variants into one row per item", () => {
    const rows = parseUmbralItems(ITEMS, "us-normal-horde", now, null);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.itemId === 2840)).toMatchObject({ minUnitPrice: 165, typicalPrice: 171, quantity: 3682 });
    expect(rows.find((r) => r.itemId === 15210)).toMatchObject({ minUnitPrice: 8000, quantity: 5 });
    expect(() => parseUmbralItems({ rows: [] }, "k", now, null)).toThrow(/timestamp/);
  });

  it("names itself in the User-Agent, caches /houses, links the item page and credits Umbral Market", async () => {
    const log: { url: string; ua?: string }[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      log.push({ url: u, ua: (init?.headers as Record<string, string>)["user-agent"] });
      const body = u.includes("/houses") ? HOUSES : u.includes("/item/2840") ? ITEM : u.includes("/items") ? ITEMS : null;
      return body ? new Response(JSON.stringify(body)) : new Response("not found", { status: 404 });
    }) as typeof fetch;
    const p = new UmbralMarketProvider({ now: () => now, fetch: f });
    const [o] = await p.items(market, [2840]);
    await p.marketSummary(market);
    expect(log.map((l) => new URL(l.url).pathname + new URL(l.url).search)).toEqual([
      "/api/forever/v1/houses?region=us",
      "/api/forever/v1/item/2840?region=us",
      "/api/forever/v1/items?region=us&set=B&faction=horde",
    ]);
    expect(log.every((l) => l.ua === UMBRAL_USER_AGENT)).toBe(true);
    expect(o!.attribution).toEqual({ text: "Data by Umbral Market", url: "https://umbralmarket.com/forever", nofollow: false });
    expect(o!.itemUrl).toBe("https://umbralmarket.com/forever/item/2840");
    expect(PROVIDER_POLICIES["umbral-market"]).toMatchObject({ mode: "live", lineage: "blizzard-api", archiveAllowed: false });
    expect(p.supports({ ...market, faction: "neutral" })).toBe(false);
  });

  it("counts as the same source as Blizzard in cross-checks", () => {
    const cc = crossCheck([obs({ provider: "blizzard", lineage: "blizzard-api" }), obs({ provider: "umbral-market", lineage: "blizzard-api", minUnitPrice: 165 })]);
    expect(cc.lineages).toBe(1);
  });
});

describe("AHPrice batch mode", () => {
  const priceBody = (url: string) => {
    const ids = new URL(url).searchParams.get("ids")!.split(",").map(Number);
    return JSON.stringify({ items: ids.map((id) => ({ item_id: id, as_of: now.toISOString(), data_age_seconds: 600, true_value_copper: 100 + id, latest_floor_copper: 90 + id })) });
  };

  it("fits each batch inside the hourly and daily limits", () => {
    expect(new AhpriceProvider({ batchEveryMinutes: 15 }).callsPerBatch()).toBe(1); // 96 batches a day, 100/day and 10/hour free
    expect(new AhpriceProvider({ batchEveryMinutes: 15, apiKey: "ahp_x" }).callsPerBatch()).toBe(260); // 25,000/day Pro
    expect(new AhpriceProvider({ batchEveryMinutes: 5 }).callsPerBatch()).toBe(0); // 288 a day cannot fit in 100
    expect(new AhpriceProvider().callsPerBatch()).toBe(0);
  });

  it("refreshes once, answers every command from memory, and lets the table expire after an hour", async () => {
    let t = now.getTime();
    const log: string[] = [];
    const f = (async (url: string | URL) => {
      log.push(String(url));
      return new Response(priceBody(String(url)), { headers: { "cache-control": "no-store" } });
    }) as typeof fetch;
    const p = new AhpriceProvider({ batchEveryMinutes: 15, now: () => new Date(t), fetch: f });
    const ids = Array.from({ length: 120 }, (_, i) => i + 1);
    expect(await p.items(market, [1])).toEqual([]); // nothing until the first batch; no on-demand call
    expect(await p.refreshBatch(market, ids)).toEqual({ requested: 120, priced: 50, dropped: 70, calls: 1 });
    expect(log).toHaveLength(1);
    for (let i = 0; i < 20; i++) await p.items(market, [2, 3]);
    expect(log).toHaveLength(1);
    expect((await p.items(market, [2, 99])).map((o) => o.itemId)).toEqual([2]);
    expect(await p.marketSummary!(market)).toHaveLength(50);
    expect((await p.health()).detail).toMatch(/batched every 15 min, last 0m ago: 50 of 120 items priced, 70 over the 50-item budget/);
    t += 61 * 60_000;
    expect(await p.items(market, [2])).toEqual([]);
  });

  it("keeps the previous batch when a refresh fails", async () => {
    let fail = false;
    const f = (async (url: string | URL) => (fail ? new Response("down", { status: 500 }) : new Response(priceBody(String(url))))) as typeof fetch;
    const p = new AhpriceProvider({ batchEveryMinutes: 15, now: () => now, fetch: f });
    await p.refreshBatch(market, [1, 2]);
    fail = true;
    await expect(p.refreshBatch(market, [1, 2])).rejects.toThrow(/500/);
    expect(await p.items(market, [1])).toHaveLength(1);
    expect((await p.health()).detail).toMatch(/error/);
  });
});
