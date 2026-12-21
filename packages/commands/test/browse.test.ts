import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cid, execute, interact, renderText, responseMode, type CommandEnv, type Reply } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { browseCardSvg, usualCell } from "../src/browse-card";
import { FixtureAdapter, ITEM_GROUPS, MarketService, groupOf, seedFromFixture } from "@fgl/market";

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
  it("without a category shows the category picker", async () => {
    const r = await run();
    expect(r.embeds[0]!.title).toContain("Browse by category");
    const select = r.controls!.flat().find((c) => c.kind === "select");
    expect(select && select.kind === "select" && select.options.map((o) => o.value)).toContain("ore");
  });

  const picks = (r: Reply) => {
    const sel = r.controls!.flat().find((c) => c.kind === "select" && c.id === cid("bp"));
    return sel && sel.kind === "select" ? sel.options.map((o) => o.label) : [];
  };

  it("draws every ore as a table picture, cheapest first", async () => {
    const r = await run({ category: "ore" });
    expect(r.embeds[0]!.image).toBe("browse.png");
    expect(r.files?.[0]?.name).toBe("browse.png");
    expect(r.files![0]!.data.subarray(1, 4).toString()).toBe("PNG");
    expect(picks(r)).toEqual(["Copper Ore", "Tin Ore", "Silver Ore", "Iron Ore"]);
    expect(ids(r)).toContain(cid("br", "supply", "ore", 1));
  });

  it("lists bars apart from ores, and sorts by most listed", async () => {
    const r = await run({ category: "bar", sort: "supply" });
    expect(picks(r)).toEqual(["Copper Bar", "Iron Bar", "Bronze Bar", "Tin Bar", "Silver Bar"]);
  });

  it("table has a column each for item, price, listed and vs usual", () => {
    const svg = browseCardSvg({
      title: "Ores",
      subtitle: "2 on the AH",
      corner: "Cheapest first",
      footer: "Normal Horde US",
      rows: [
        { name: "Copper Ore", icon: null, price: 153, quantity: 4345, vsUsualBps: 0 },
        { name: "Truesilver Ore", icon: null, price: 22_75, quantity: 1734, vsUsualBps: -1600 },
      ],
    });
    for (const s of ["ITEM", "PRICE EACH", "LISTED", "VS USUAL", "Copper Ore", "4,345", "usual", "16% under"]) expect(svg).toContain(s);
    expect(svg.indexOf("Copper Ore")).toBeLessThan(svg.indexOf("Truesilver Ore"));
    expect(usualCell(1500)).toEqual({ label: "15% over", tone: "bad" });
    expect(usualCell(null).label).toBe("new");
  });

  it("switches category from the menu, and opens an item's price card as a new message", async () => {
    expect(responseMode("br")).toBe("update");
    expect(responseMode("bp")).toBe("new");
    const r = await interact(env, { customId: cid("br", "price"), values: ["stone"], interactionId: `c-${++seq}`, caller });
    expect(picks(r)).toContain("Rough Stone");
    const p = await interact(env, { customId: cid("bp"), values: ["2770"], interactionId: `c-${++seq}`, caller });
    expect(renderText(p)).toContain("Copper Ore");
  });

  it("is on the menu", async () => {
    const r = await execute(env, { name: "menu", options: {}, interactionId: `m-${++seq}`, caller });
    expect(ids(r)).toContain(cid("m", "browse"));
    for (const row of r.controls!) expect(row.length).toBeLessThanOrEqual(5);
  });
});
