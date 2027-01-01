import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cid, execute, interact, renderText, responseMode, type CommandEnv, type Reply } from "@fgl/commands";
import { items, marketListings, marketPrices, openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { browseCardSvg, usualCell } from "../src/browse-card";
import { boardCardSvg, boardMood } from "../src/board-card";
import { gearListCardSvg } from "../src/gear-list-card";
import { FixtureAdapter, ITEM_GROUPS, MarketService, groupOf, marketOverview, saveGear, seedFromFixture, type GearItem } from "@fgl/market";

const clock = new Date("2026-12-20T06:23:00Z");
let h: DbHandle;
let env: CommandEnv;
let seq = 0;

beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  const adapter = new FixtureAdapter();
  await seedFromFixture(h.db, adapter);
  env = { db: h.db, market: new MarketService(h.db, { adapter }), ledger: new Ledger(h.db), now: () => clock, allowedGuildIds: ["guild-1"], allowedUserIds: [], defaultCharacter: adapter.data.defaultCharacter };
});
afterAll(() => h.close());

const caller = { discordUserId: "browser", displayName: "Browser", guildId: "guild-1" };
const run = (options: Record<string, string | number> = {}) => execute(env, { name: "browse", options, interactionId: `b-${++seq}`, caller });
const ids = (r: Reply) => (r.controls ?? []).flat().map((c) => c.id);

describe("item groups", () => {
  it("sorts items into groups by Blizzard class and subclass, splitting ores from bars by name", () => {
    const g = (name: string, itemClass: number | null, itemSubclass: number | null) => groupOf({ name, itemClass, itemSubclass });
    expect(g("Copper Ore", 7, 7)).toBe("ore");
    expect(g("Thorium Bar", 7, 7)).toBe("bar");
    expect(g("Heavy Stone", 7, 7)).toBe("stone");
    expect(g("Shadowgem", 7, 7)).toBe("gem");
    expect(g("Peacebloom", 7, 9)).toBe("herb");
    expect(g("Runecloth", 7, 5)).toBe("cloth");
    expect(g("Rugged Leather", 7, 6)).toBe("leather");
    expect(g("Essence of Fire", 7, 10)).toBe("elemental");
    expect(g("Strange Dust", 7, 12)).toBe("enchanting");
    expect(g("Major Healing Potion", 0, 1)).toBe("potion");
    expect(g("Flask of the Titans", 0, 3)).toBe("elixir");
    expect(g("Heavy Runecloth Bandage", 0, 7)).toBe("bandage");
    expect(g("Dense Sharpening Stone", 0, 6)).toBe("enhance");
    expect(g("Chocolate Bar", 0, 5)).toBe("food");
    expect(g("Pattern: Runecloth Bag", 9, 2)).toBe("recipe");
    expect(g("Thorium Poleaxe", 2, 6)).toBe("weapon");
    expect(g("Belamoore's Research Journal", 12, 0)).toBeNull();
  });

  it("falls back to names when the class is not stored yet", () => {
    const g = (name: string) => groupOf({ name, itemClass: null, itemSubclass: null });
    expect([g("Copper Ore"), g("Bronze Bar"), g("Rough Stone"), g("Weak Flux"), g("Small Lustrous Pearl"), g("Silverleaf"), g("Linen Cloth"), g("Medium Leather"), g("Healing Potion")]).toEqual([
      "ore", "bar", "stone", "stone", "gem", "herb", "cloth", "leather", "potion",
    ]);
    expect(g("Rough Grinding Stone")).toBe("stone");
    expect(g("Sterling Silver Leggings")).toBeNull();
  });

  it("fits Discord's 25-choice limit", () => {
    expect(ITEM_GROUPS.length).toBeLessThanOrEqual(25);
  });
});

describe("/browse", () => {
  it("without a category shows the market board: one picture, every category one tap away", async () => {
    const r = await run();
    expect(r.embeds[0]!.image).toBe("market.png");
    expect(r.files![0]!.data.subarray(1, 4).toString()).toBe("PNG");
    const select = r.controls!.flat().find((c) => c.kind === "select");
    expect(select && select.kind === "select" && select.options.map((o) => o.value)).toEqual([...ITEM_GROUPS.map((gr) => gr.key), "all:deal", "all:over", "all:value", "all:supply"]);
    expect(select && select.kind === "select" && select.options.find((o) => o.value === "ore")?.description).toMatch(/^\d+ up/);
    expect(ids(r)).toEqual(expect.arrayContaining([cid("br", "price", "ore", 1), cid("br", "price", "herb", 1), cid("br", "deal", "all", 1), cid("br", "over", "all", 1), cid("s"), cid("hm", "more")]));
    // The board has no dashboard link, so all five rows are free: the last one is Share.
    expect(r.links).toBeUndefined();
    expect(r.controls!.length).toBe(5);
    expect(r.controls![4]![0]!.id).toBe(cid("sh", "board"));
    for (const row of r.controls!) expect(row.length).toBeLessThanOrEqual(5);
  });

  it("the board picture has a tile per category with counts and how prices sit against usual", () => {
    const svg = boardCardSvg({
      title: "Auction house now",
      subtitle: "40 items up · 3 cheap",
      footer: "Normal Horde US",
      tiles: [
        { label: "Ores", icon: null, listed: 12, below: 2, vsUsualBps: -800 },
        { label: "Bars", icon: null, listed: 9, below: 0, vsUsualBps: 1200 },
        { label: "Bags", icon: null, listed: 0, below: 0, vsUsualBps: null },
      ],
    });
    for (const s of ["Ores", "12 up", "2 cheap", "8% under usual", "12% over usual", "none listed"]) expect(svg).toContain(s);
    expect(boardMood(200).label).toBe("usual prices");
  });

  it("summarizes every category from the latest snapshot", async () => {
    const ctx = await env.market.context(clock);
    const o = await marketOverview(h.db, ctx);
    expect(o.groups.map((x) => x.group)).toEqual(ITEM_GROUPS.map((gr) => gr.key));
    const ore = o.groups.find((x) => x.group === "ore")!;
    expect(ore.listed).toBe(4);
    expect(ore.top).not.toBeNull();
    expect(o.listed).toBe(o.groups.reduce((s, x) => s + x.listed, 0));
  });

  it("Cheap now lists every category, furthest under usual first", async () => {
    const r = await run({ category: "all" });
    expect(r.files?.[0]?.name).toBe("browse.png");
    expect(picks(r).length).toBeGreaterThan(0);
    expect(ids(r)).toEqual(expect.arrayContaining([cid("bs", "all"), cid("hm")]));
  });

  it("offers every sort in a Sort by list, and whole-market lists in the category list", async () => {
    const r = await run({ category: "ore" });
    const sort = r.controls!.flat().find((c) => c.kind === "select" && c.id === cid("bs", "ore"));
    expect(sort && sort.kind === "select" && sort.options.map((o) => o.value)).toEqual(["price", "priceDesc", "deal", "over", "supply", "value", "name"]);
    const desc = await interact(env, { customId: cid("bs", "ore"), values: ["priceDesc"], interactionId: `c-${++seq}`, caller });
    expect(picks(desc)).toEqual(["Iron Ore", "Silver Ore", "Tin Ore", "Copper Ore"]);
    const over = await interact(env, { customId: cid("br", "price"), values: ["all:over"], interactionId: `c-${++seq}`, caller });
    expect(picks(over).length).toBeGreaterThan(0);
    expect(over.controls!.flat().some((c) => c.kind === "select" && c.id === cid("bs", "all"))).toBe(true);
    // A Browse button is always there to go back to the board.
    expect(ids(r)).toContain(cid("hm"));
  });

  const picks = (r: Reply) => {
    const sel = r.controls!.flat().find((c) => c.kind === "select" && c.id.startsWith("fgl:bp"));
    return sel && sel.kind === "select" ? sel.options.map((o) => o.label) : [];
  };

  it("draws every ore as a table picture, cheapest first", async () => {
    const r = await run({ category: "ore" });
    expect(r.embeds[0]!.image).toBe("browse.png");
    expect(r.files?.[0]?.name).toBe("browse.png");
    expect(r.files![0]!.data.subarray(1, 4).toString()).toBe("PNG");
    expect(picks(r)).toEqual(["Copper Ore", "Tin Ore", "Silver Ore", "Iron Ore"]);
    expect(ids(r)).toContain(cid("bs", "ore"));
  });

  it("lists bars apart from ores, and sorts by most listed", async () => {
    const r = await run({ category: "bar", sort: "supply" });
    expect(picks(r)).toEqual(["Copper Bar", "Iron Bar", "Bronze Bar", "Tin Bar", "Silver Bar"]);
  });

  it("table has a column each for item, price now, usual price, listed and vs usual", () => {
    const svg = browseCardSvg({
      title: "Ores",
      subtitle: "2 on the AH",
      corner: "Cheapest first",
      footer: "Normal Horde US",
      rows: [
        { name: "Copper Ore", icon: null, price: 153, quantity: 4345, usual: 150, vsUsualBps: 0 },
        { name: "Truesilver Ore", icon: null, price: 22_75, quantity: 1734, usual: null, vsUsualBps: -1600 },
      ],
    });
    for (const s of ["ITEM", "PRICE NOW", "USUAL", "LISTED", "VS USUAL", "Copper Ore", "4,345", "usual", "16% under"]) expect(svg).toContain(s);
    expect(svg.indexOf("Copper Ore")).toBeLessThan(svg.indexOf("Truesilver Ore"));
    expect(usualCell(1500)).toEqual({ label: "15% over", tone: "bad" });
    expect(usualCell(null).label).toBe("new");
  });

  it("switches category from the menu, opens an item in place with a Back button, and goes back", async () => {
    expect(responseMode("br")).toBe("update");
    expect(responseMode("bp")).toBe("update");
    expect(responseMode("hm")).toBe("update");
    const r = await interact(env, { customId: cid("br", "price"), values: ["stone"], interactionId: `c-${++seq}`, caller });
    expect(picks(r)).toContain("Rough Stone");
    expect(ids(r)).toContain(cid("hm"));
    const ore = await run({ category: "ore", sort: "supply" });
    const sel = ore.controls!.flat().find((c) => c.kind === "select" && c.id.startsWith("fgl:bp"))!;
    expect(sel.id).toBe(cid("bp", "supply", "ore", 1));
    const p = await interact(env, { customId: sel.id, values: ["2770"], interactionId: `c-${++seq}`, caller });
    expect(renderText(p)).toContain("Copper Ore");
    const back = p.controls!.flat().find((c) => c.kind === "button" && c.label === "Back to Ores");
    expect(back?.id).toBe(cid("br", "supply", "ore", 1));
    // "All Ores" gives way to the Back button, so there is one way back.
    expect(p.controls!.flat().some((c) => c.kind === "button" && c.label === "All Ores")).toBe(false);
    const searched = await execute(env, { name: "price", options: { item: "copper ore", quantity: 1 }, interactionId: `c-${++seq}`, caller });
    expect(searched.controls!.flat().find((c) => c.kind === "button" && c.label === "All Ores")?.id).toBe(cid("br", "price", "ore", 1));
    expect(searched.controls!.flat().some((c) => c.id === cid("hm"))).toBe(true);
    for (const row of p.controls!) expect(row.length).toBeLessThanOrEqual(5);
    // Old lists' item menus (no arguments) still open the card.
    const old = await interact(env, { customId: cid("bp"), values: ["2770"], interactionId: `c-${++seq}`, caller });
    expect(renderText(old)).toContain("Copper Ore");
  });

  it("/menu and 🏠 Home open the board; 🧰 More has the rest", async () => {
    const r = await execute(env, { name: "menu", options: {}, interactionId: `m-${++seq}`, caller });
    expect(r.embeds[0]!.image).toBe("market.png");
    const home = await interact(env, { customId: cid("hm"), interactionId: `c-${++seq}`, caller });
    expect(home.embeds[0]!.image).toBe("market.png");
    const more = await interact(env, { customId: cid("hm", "more"), interactionId: `c-${++seq}`, caller });
    expect(ids(more)).toEqual(expect.arrayContaining([cid("hm"), cid("m", "deals"), cid("m", "invest"), cid("m", "economy")]));
  });
});

describe("filtering a category by type", () => {
  const sel = (r: Reply, prefix: string) => r.controls!.flat().find((c) => c.kind === "select" && c.id.startsWith(prefix));
  const names = (r: Reply) => {
    const s = sel(r, "fgl:bp");
    return s && s.kind === "select" ? s.options.map((o) => o.label) : [];
  };

  beforeAll(async () => {
    const ctx = await env.market.context(clock);
    const gear = [
      { id: 990001, name: "Test Broadsword", itemClass: 2, itemSubclass: 7, price: 50_00 },
      { id: 990002, name: "Test Claymore", itemClass: 2, itemSubclass: 8, price: 90_00 },
      { id: 990003, name: "Test Greatsword", itemClass: 2, itemSubclass: 8, price: 70_00 },
      { id: 990004, name: "Test Chain Vest", itemClass: 4, itemSubclass: 3, price: 30_00 },
      { id: 990005, name: "Test Robe", itemClass: 4, itemSubclass: 1, price: 20_00 },
    ];
    await h.db.insert(items).values(gear.map((g) => ({ id: g.id, name: g.name, category: "gear", itemClass: g.itemClass, itemSubclass: g.itemSubclass, stackSize: 1, isCommodity: false })));
    await h.db.insert(marketPrices).values(gear.map((g) => ({ snapshotId: ctx.snapshot!.id, itemId: g.id, minUnitPriceCopper: g.price, totalQuantity: 1, listingCount: 1 })));
  });

  it("weapons get a type list with counts, and picking one narrows the table", async () => {
    const r = await run({ category: "weapon" });
    const types = sel(r, cid("br", "price", "t"));
    expect(types && types.kind === "select" && types.options.map((o) => [o.label, o.description])).toEqual([
      ["All weapons", "3 up"],
      ["One-hand swords", "1 up"],
      ["Two-hand swords", "2 up"],
    ]);
    const two = await interact(env, { customId: cid("br", "price", "t"), values: ["weapon.8"], interactionId: `t-${++seq}`, caller });
    expect(names(two)).toEqual(["Test Greatsword", "Test Claymore"]);
    // Sorting and paging keep the filter.
    expect(sel(two, "fgl:bs")!.id).toBe(cid("bs", "weapon.8"));
    const desc = await interact(env, { customId: cid("bs", "weapon.8"), values: ["priceDesc"], interactionId: `t-${++seq}`, caller });
    expect(names(desc)).toEqual(["Test Claymore", "Test Greatsword"]);
    // Opening an item comes back to the filtered list.
    const card = await interact(env, { customId: sel(two, "fgl:bp")!.id, values: ["990002"], interactionId: `t-${++seq}`, caller });
    expect(card.controls!.flat().find((c) => c.kind === "button" && c.label === "Back to Two-hand swords")?.id).toBe(cid("br", "price", "weapon.8", 1));
    for (const row of two.controls!) expect(row.length).toBeLessThanOrEqual(5);
    expect(two.controls!.length).toBeLessThanOrEqual(5);
  });

  it("armor filters by material; categories without types have no type list", async () => {
    const r = await run({ category: "armor.3" });
    expect(names(r)).toEqual(["Test Chain Vest"]);
    const types = sel(r, cid("br", "price", "t"));
    expect(types && types.kind === "select" && types.options.find((o) => o.selected)?.label).toBe("Mail armor");
    expect(sel(await run({ category: "ore" }), cid("br", "price", "t"))).toBeUndefined();
  });

  it("a weapon's price card offers its own type", async () => {
    const p = await execute(env, { name: "price", options: { item: "990003", quantity: 1 }, interactionId: `t-${++seq}`, caller });
    expect(p.controls!.flat().find((c) => c.kind === "button" && c.label === "All two-hand swords")?.id).toBe(cid("br", "price", "weapon.8", 1));
  });

  const button = (r: Reply, label: string) => r.controls!.flat().find((c) => c.kind === "button" && c.label === label);
  const press = (customId: string, values?: string[]) => interact(env, { customId, values, interactionId: `t-${++seq}`, caller });

  it("says so and shows prices while item stats aren't there", async () => {
    const r = await run({ category: "weapon", show: "stats" });
    expect(renderText(r)).toMatch(/Item stats are turned off/);
    expect(names(r)).toHaveLength(3);
  });

  it("shares the board and a table as public copies of the same view", async () => {
    const board = await press(cid("sh", "board"));
    expect(board).toMatchObject({ ephemeral: false });
    expect(board.controls).toBeUndefined();
    expect(board.embeds[0]!.image).toBe("market.png");
    expect(renderText(board)).not.toMatch(/Tap a category/);
    const table = await press(cid("bs", "ore"), ["supply"]);
    expect(button(table, "Share")!.id).toBe(cid("sh", "browse", "supply", "ore", 1));
    const copy = await press(button(table, "Share")!.id);
    expect(copy.ephemeral).toBe(false);
    expect(copy.embeds[0]!.image).toBe("browse.png");
    expect(copy.files![0]!.data.equals(table.files![0]!.data)).toBe(true);
  });

  it("switches weapons and armor between prices and stats, and keeps the view", async () => {
    const base = { slot: 17, quality: 3, itemLevel: 40, requiredLevel: 35, classMask: -1, armor: 0, dps: 30, budget: 40, stats: {}, speed: 3, spread: 0.4 };
    const item = (id: number, name: string, x: Partial<GearItem>): [number, GearItem] => [id, { id, name, itemClass: 2, subclass: 8, known: true, ...base, ...x }];
    const snapshotId = (await env.market.context(clock)).snapshot!.id;
    await saveGear(
      h.db,
      {
        items: new Map([
          item(990002, "Test Claymore", { stats: { stamina: 9, strength: 12 }, effects: ["Chance on hit: Burns the target for 20 damage."], flavor: "Still warm.", classMask: 3 }),
          item(990003, "Test Greatsword", { known: false, quality: 2 }),
        ]),
        suffixes: new Map([[500, { id: 500, name: "of the Bear", shares: { strength: 5000, stamina: 5000 } }]]),
      },
      clock,
    );
    const bear = JSON.stringify([["bonus_lists", [500]]]);
    await h.db.insert(marketListings).values([80_00, 70_00].map((unitPriceCopper, i) => ({ snapshotId, itemId: 990003, variant: bear, auctionId: `bear-${i}`, quantity: 1, unitPriceCopper })));

    const prices = await run({ category: "weapon.8" });
    const r = await press(button(prices, "Show stats")!.id);
    expect(names(r)).toEqual(["Test Greatsword", "Test Claymore"]);
    const items = r.controls!.flat().find((c) => c.kind === "select" && c.id.startsWith("fgl:bp"));
    expect(items && items.kind === "select" && items.options.map((o) => o.description)).toEqual(["70s · 1 version: of the Bear +20 strength, +20 stamina", "90s · +12 strength, +9 stamina · Chance on hit: Burns the target for 20 damage."]);
    // Sorting, types, categories and the way back all stay on stats.
    expect(sel(r, "fgl:bs")!.id).toBe(cid("bs", "weapon.8~s"));
    const values = (id: string) => { const s = sel(r, id); return s?.kind === "select" ? s.options.map((o) => o.value) : []; };
    expect(values(cid("br", "price", "t"))).toContain("weapon.8~s");
    expect(values(cid("br", "price"))).toEqual(expect.arrayContaining(["armor~s", "ore"]));
    expect(button(r, "Show prices")!.id).toBe(cid("br", "price", "weapon.8", 1));
    for (const row of r.controls!) expect(row.length).toBeLessThanOrEqual(5);
    expect(r.controls!.length).toBeLessThanOrEqual(5);

    // Page and sort stay when the view switches, both ways.
    const sorted = await press(cid("bs", "weapon.8"), ["priceDesc"]);
    expect(button(sorted, "Show stats")!.id).toBe(cid("br", "priceDesc", "weapon.8~s", 1));

    const card = await press(items!.id, ["990002"]);
    const text = renderText(card);
    expect(text).toMatch(/Two-hand sword · item level 40 · requires level 35 · Warrior, Paladin only/);
    expect(text).toMatch(/30\.0 dps · 72–108 damage · speed 3\.0/);
    expect(text).toMatch(/Chance on hit: Burns the target/);
    expect(text).toMatch(/"Still warm\."/);
    expect(button(card, "Back to Two-hand swords")!.id).toBe(cid("br", "price", "weapon.8~s", 1));
    // Sharing keeps the stats, on the table and on the card.
    expect(button(r, "Share")!.id).toBe(cid("sh", "browse", "price", "weapon.8~s", 1));
    expect(button(card, "Share")!.id).toBe(cid("sh", "p", 990002, 1, "s"));
    const shared = await press(button(card, "Share")!.id);
    expect(shared.ephemeral).toBe(false);
    expect(renderText(shared)).toMatch(/Chance on hit: Burns the target/);
    // Other categories have no stats to show.
    expect(button(await run({ category: "ore", show: "stats" }), "Show prices")).toBeUndefined();
  });

  it("asks Blizzard about an item the tables don't have", async () => {
    const detail = { id: 990001, name: "Test Broadsword", kind: "WEAPON", itemClass: 2, subclass: 7, quality: 4, stats: { agility: 8 }, otherStats: ["+18 Attack Power vs Beasts"], armor: 0, dps: 21.4, enchants: [], effects: ["Equip: Glows."] };
    const r = await execute({ ...env, itemDetails: { detail: async (id) => (id === 990001 ? detail : null) } }, { name: "browse", options: { category: "weapon.7", show: "stats" }, interactionId: `t-${++seq}`, caller });
    const list = r.controls!.flat().find((c) => c.kind === "select" && c.id.startsWith("fgl:bp"));
    expect(list && list.kind === "select" && list.options[0]!.description).toBe("50s · +8 agility, +18 Attack Power vs Beasts · Equip: Glows.");
  });

  it("draws rows as tall as what an item does", () => {
    const facts = { quality: 4, kind: "Ring", weapon: "", stats: ["+5 stamina"], versions: [], effects: [], set: null, flavor: null, note: null };
    const svg = (effects: string[]) => gearListCardSvg({ title: "Armor", subtitle: "1 on the AH", corner: "Cheapest first", footer: "f", rows: [{ name: "Band", icon: null, price: 100, facts: { ...facts, effects } }] });
    const height = (s: string) => Number(/height="(\d+)"/.exec(s)![1]);
    expect(svg(["Use: Glows."])).toContain("Use: Glows.");
    expect(height(svg(["Use: Glows.", "Equip: Hums."]))).toBeGreaterThan(height(svg([])));
  });
});
