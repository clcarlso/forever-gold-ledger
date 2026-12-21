import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute, renderText, type CommandEnv } from "@fgl/commands";
import { openMigratedDb, recipes, sourceSnapshots, transactions, users, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import {
  FixtureAdapter,
  FixtureInUseError,
  MarketService,
  UmbralMarketProvider,
  catalogLoaded,
  categoryOfClass,
  getItem,
  parseUmbralCatalogItems,
  parseUmbralRecipes,
  purgeFixtureData,
  searchItems,
  seedFromFixture,
  syncCatalogFromUmbral,
} from "@fgl/market";

// Shapes as Umbral Market returned them on 2026-12-20 (/items rows trimmed to a few items).
const clock = new Date("2026-12-20T17:00:00Z");
const ts = Math.floor(clock.getTime() / 1000) - 1800;
const FIELDS = ["id", "bkey", "sfx", "name", "q", "icon", "cls", "sub", "ilvl", "req", "minp", "mkt", "med", "qty", "n", "chg24", "inv", "sold_per_day", "sale_rate", "avg_sale"];
const ITEMS = {
  region: "us",
  set: "B",
  label: "PvE",
  faction: "horde",
  house: 114,
  ts,
  scanned: ts + 60,
  fields: FIELDS,
  rows: [
    [2840, "", "", "Copper Bar", 1, "inv_ingot_02", 7, 7, 10, 0, 165, 171, 175, 3682, 96, 0.0, 0, 2991.9, 0.89, 147],
    [2770, "", "", "Copper Ore", 1, "inv_ore_copper_01", 7, 7, 10, 0, 90, 95, 100, 5000, 120, 0.0, 0, 1000, 0.5, 90],
    [2589, "", "", "Linen Cloth", 1, "inv_fabric_linen_01", 7, 5, 5, 0, 20, 44, 40, 33873, 300, 0.0, 0, 26000, 0.9, 30],
    [15211, "bk1", "of the Bear", "Militant Shortsword of the Bear", 2, "inv_sword_04", 2, 7, 20, 15, 9000, 9500, 9800, 1, 1, 0.0, 13, 1, 0.1, 9000],
    [15211, "", "", "Militant Shortsword", 2, "inv_sword_04", 2, 7, 20, 15, 8000, 8500, 8800, 2, 2, 0.0, 13, 1, 0.1, 8000],
    [929, "", "", "Healing Potion", 1, "inv_potion_51", 0, 1, 22, 12, 300, 320, 330, 200, 20, 0.0, 0, 500, 0.5, 300],
    [3711, "", "", "Belamoore's Research Journal", 1, "inv_misc_book_01", 12, 0, 1, 0, 1, 1, 1, 82, 82, 0.0, 0, 1.8, 0.04, 5],
  ],
};
const HOUSES = { region: "us", default_set: "B", sets: [{ set: "B", ruleset: "normal", label: "PvE", empty: false, houses: { alliance: 111, horde: 114, neutral: 117 } }] };
const RECIPES = {
  n: 3,
  recipes: [
    { name: "Smelt Copper", product: 2840, profession: "mining", qty: 1, reagents: [[2770, 1]], recipe: 3324, skill: null, spell: 2657, yellow: 25 },
    { name: "Weak Flux Thing", product: 2840, profession: "blacksmithing", qty: 2, reagents: [[2770, 2], [3857, 1]], recipe: 9001, skill: 50, spell: 9001 },
    { name: "Enchant Bracer", product: null, profession: "enchanting", qty: 1, reagents: [[10940, 1]], recipe: 9002, skill: 1, spell: 9002 },
  ],
};

function umbralFetch(log: string[] = []) {
  return (async (url: string | URL) => {
    const u = String(url);
    log.push(u);
    if (u.includes("/houses")) return new Response(JSON.stringify(HOUSES));
    if (u.includes("/items?")) return new Response(JSON.stringify(ITEMS), { headers: { "cache-control": "max-age=300" } });
    if (u.includes("/recipes")) return new Response(JSON.stringify(RECIPES));
    if (u.includes("/item/15211")) return new Response(JSON.stringify({ region: "us", url: "https://umbralmarket.com/forever/item/15211", prices: [{ set: "B", faction: "horde", house: 114, bkey: "", sfx: "", ts, scanned: ts + 60, minp: 8000, mkt: 8500, med: 8800, qty: 2, n: 2 }] }));
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

describe("catalog from Umbral Market", () => {
  it("maps item classes to categories and keeps one plain row per item", () => {
    expect([0, 2, 4, 5, 7, 12].map(categoryOfClass)).toEqual(["consumable", "gear", "gear", "trade-goods", "trade-goods", "quest"]);
    const rows = parseUmbralCatalogItems(ITEMS);
    expect(rows).toHaveLength(6);
    expect(rows.find((r) => r.id === 15211)).toMatchObject({ name: "Militant Shortsword", category: "gear", stackSize: 1 });
  });

  it("reads recipes, skipping those without a product", () => {
    const { recipes: rs, skipped } = parseUmbralRecipes(RECIPES);
    expect(skipped).toBe(1);
    expect(rs[0]).toMatchObject({ id: 3324, name: "Smelt Copper", skillRequired: 25, outputItemId: 2840, materials: [{ itemId: 2770, quantity: 1 }] });
  });
});

describe("live sources only (MARKET_PROVIDER=none)", () => {
  let h: DbHandle;
  let env: CommandEnv;
  const log: string[] = [];
  beforeAll(async () => {
    h = await openMigratedDb("pglite://memory");
    // An existing database with the sample data in it, as it was before the switch.
    await seedFromFixture(h.db, new FixtureAdapter());
    const umbral = new UmbralMarketProvider({ now: () => clock, fetch: umbralFetch(log) });
    const market = new MarketService(h.db, { liveProviders: [umbral], ignoreProviders: ["fixture"] });
    env = { db: h.db, market, ledger: new Ledger(h.db), now: () => clock, allowedGuildIds: [], allowedUserIds: [] };
    expect(await catalogLoaded(h.db)).toBe(false);
    const r = await syncCatalogFromUmbral(h.db, umbral, market.liveMarket(await market.context(clock)));
    expect(r).toMatchObject({ items: 6, recipes: 2, skippedRecipes: 1, placeholders: 1 });
  });
  afterAll(() => h.close());

  const run = (name: string, options = {}) =>
    execute(env, { name, options, view: "full", interactionId: `i-${Math.random()}`, caller: { discordUserId: "u1", guildId: "g" } }).then(renderText);

  it("stores the real catalog and makes any item findable", async () => {
    expect(await catalogLoaded(h.db)).toBe(true);
    expect((await getItem(h.db, 2840))?.vendorSellCopper).toBe(0); // sample vendor prices cleared
    expect((await getItem(h.db, 3857))?.name).toBe("Item 3857"); // reagent never seen on the AH
    expect(await getItem(h.db, 2589)).toMatchObject({ itemClass: 7, itemSubclass: 5 }); // kept for /browse
    const found = await searchItems(h.db, "militant", 25);
    expect(found.map((i) => i.id)).toContain(15211);
  });

  it("/price shows live prices and says a cost needs listings, without the sample book", async () => {
    const out = await run("price", { item: "Militant Shortsword", quantity: 3 });
    expect(out).toContain("Cost needs every auction listing");
    expect(out).toMatch(/Umbral Market.*lowest 80s \(2 listed\)/);
    expect(out).not.toMatch(/Fixture data|What you'd buy/);
    expect(out).toContain("Live sources only · no stored listings");
  });

  it("/deals explains why there are none instead of using sample data", async () => {
    const out = await run("deals", { budget: "10g" });
    expect(out).toContain("No auction listings are stored");
    expect(out).not.toMatch(/Buy \*\*/);
  });

  it("the purge stops if the ledger uses a sample-only item", async () => {
    const [u] = await h.db.insert(users).values({ discordUserId: "purge-test" }).returning();
    const [t] = await h.db.insert(transactions).values({ userId: u!.id, kind: "buy", itemId: 900001, quantity: 1, unitPriceCopper: 100, grossCopper: 100, cashDeltaCopper: -100, effects: {}, interactionId: "purge-test-1", occurredAt: clock } as never).returning();
    const fixture = new FixtureAdapter().data;
    const real = new Set(parseUmbralCatalogItems(ITEMS).map((i) => i.id));
    await expect(purgeFixtureData(h.db, fixture, real)).rejects.toBeInstanceOf(FixtureInUseError);
    expect((await h.db.select().from(sourceSnapshots)).filter((s) => s.provider === "fixture").length).toBeGreaterThan(0); // nothing deleted
    await h.db.delete(transactions);
    expect(t).toBeDefined();
  });

  it("the purge removes sample snapshots, recipes and made-up items, and keeps real items", async () => {
    const fixture = new FixtureAdapter().data;
    const real = new Set(parseUmbralCatalogItems(ITEMS).map((i) => i.id));
    const r = await purgeFixtureData(h.db, fixture, real);
    expect(r.snapshots).toBeGreaterThan(0);
    expect(r.recipes).toBe(fixture.recipes.length);
    expect(r.items).toEqual(expect.arrayContaining([900001, 900005]));
    expect(await getItem(h.db, 900001)).toBeUndefined();
    expect((await getItem(h.db, 2840))?.name).toBe("Copper Bar");
    expect(await h.db.select().from(sourceSnapshots)).toHaveLength(0);
    expect((await h.db.select().from(recipes)).every((x) => x.source === "umbral-market")).toBe(true);
  });
});
