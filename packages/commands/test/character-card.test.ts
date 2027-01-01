import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMMANDS, autocomplete, cid, execute, helpChoices, interact, parseCid, renderText, responseMode, type CommandEnv, type Reply } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import {
  CharacterNotFoundError,
  FixtureAdapter,
  MarketService,
  parseCharacter,
  parseSheet,
  resolveItem,
  saveGear,
  saveSources,
  seedFromFixture,
  type CharacterSource,
  type GearItem,
  type ItemSources,
  type QuestData,
  type TalentSource,
  type WornItem,
} from "@fgl/market";
import { wornFacts } from "../src/gear-text";
import { talentPanels } from "../src/talent-card";
import { wornCardSvg } from "../src/worn-card";

const NOW = new Date("2026-12-20T18:30:00Z");
const SUMMARY = { name: "Aria", surname: "Stonefield", level: 42, faction: { type: "HORDE" }, race: { name: "Undead" }, character_class: { name: "Warrior" }, ruleset: { name: "Normal" }, last_login_timestamp: NOW.getTime() - 3_600_000 };
const EQUIPMENT = {
  equipped_items: [
    { item: { id: 9001 }, slot: { type: "WAIST" }, name: "Worn Belt", quality: { type: "UNCOMMON" }, inventory_type: { type: "WAIST" }, item_class: { id: 4 }, item_subclass: { id: 3 }, armor: { value: 50 }, stats: [{ type: { type: "STRENGTH" }, value: 3 }, { value: 1, display: {} }], enchantments: [{ display_string: "Enchanted: Stamina +4" }] },
    { item: { id: 9002 }, slot: { type: "SHIRT" }, name: "Linen Shirt", inventory_type: { type: "BODY" }, item_class: { id: 4 }, item_subclass: { id: 0 } },
  ],
};
const sheetOf = (slug: string) =>
  parseSheet(slug, {
    summary: SUMMARY,
    equipment: EQUIPMENT,
    statistics: { health: 2100, power: 1000, power_type: { name: "Rage" }, strength: { effective: 120 }, melee_crit: { value: 7.25 } },
    specializations: { specialization_groups: [{ is_active: false, specializations: [] }, { is_active: true, specializations: [{ specialization_name: "Fury", spent_points: 5, talents: [{ talent: { id: 71, name: "Cruelty" }, talent_rank: 5, spell_tooltip: { description: "More crit." } }] }, { specialization_name: "Arms", spent_points: 28, talents: [] }] }] },
    professions: { primaries: [{ profession: { name: "Mining" }, tiers: [{ skill_points: 186, max_skill_points: 225 }] }] },
    reputations: { reputations: [{ faction: { name: "Undercity" }, standing: { name: "Honored", tier: 5, value: 300, max: 12000 } }] },
    quests: { in_progress: [{ id: 2, name: "The Old Mill" }] },
    completed: { quests: [{ id: 1 }] },
    media: {},
  });

const quest = (id: number, name: string, x: Partial<QuestData> = {}): QuestData => ({ id, name, level: 38, minLevel: 30, side: null, classes: null, zone: "Elm Forest", type: null, starts: [{ kind: "npc", id: 12, name: "Miller Jo", zone: "Elm Forest", x: 30, y: 40.5 }], ends: [], needsAll: [], needsAny: [], next: null, leadsTo: null, ...x });
const empty = { total: 0, top: [] };
const from = (name: string, x: Partial<ItemSources> = {}): ItemSources => ({ name, quests: [], drops: empty, objects: empty, containers: empty, vendors: empty, startsQuest: null, ...x });
const gear = (id: number, name: string, slot: number, strength: number, x: Partial<GearItem> = {}): GearItem => ({ id, name, itemClass: 4, subclass: 3, slot, quality: 2, itemLevel: 40, requiredLevel: 35, classMask: -1, armor: 60, dps: 0, stats: { strength }, budget: 0, known: true, ...x });

describe("/character and /source", () => {
  let h: DbHandle;
  let env: CommandEnv;
  let listedId: number;
  let n = 0;
  const caller = { discordUserId: "sheet-user", displayName: "Player", guildId: "guild-1" };
  const run = (name: string, options: Record<string, string | number> = {}, subcommand?: string) => execute(env, { name, subcommand, options, interactionId: `sheet-${++n}`, caller });
  const click = (customId: string, values?: string[]) => interact(env, { customId, values, interactionId: `sheet-${++n}`, caller });
  const ids = (r: Reply) => (r.controls ?? []).flat().map((c) => c.id);
  const select = (r: Reply, action: string) => (r.controls ?? []).flat().find((c) => c.kind === "select" && c.id.startsWith(cid(action as "is"))) as { options: { label: string; value: string }[] } | undefined;

  beforeAll(async () => {
    h = await openMigratedDb("pglite://memory");
    const adapter = new FixtureAdapter();
    await seedFromFixture(h.db, adapter);
    const bar = await resolveItem(h.db, "Copper Bar");
    listedId = bar.kind === "found" ? bar.item.id : 0;
    const source: CharacterSource = {
      fetchCharacter: async () => parseCharacter("aria-stonefield", SUMMARY, {}),
      fetchSheet: async (name) => {
        if (/nobody/i.test(name)) throw new CharacterNotFoundError(name);
        return sheetOf("aria-stonefield");
      },
    };
    env = { db: h.db, market: new MarketService(h.db, { adapter }), ledger: new Ledger(h.db), now: () => NOW, allowedGuildIds: ["guild-1"], allowedUserIds: [], characters: source };
  });
  afterAll(() => h.close());

  it("says what to do before anything is loaded", async () => {
    expect(renderText(await run("character"))).toMatch(/\/settings character/);
    expect(renderText(await run("character", { name: "Nobody Here" }))).toMatch(/no character called "Nobody Here"/);
    expect(renderText(await run("source", { item: "item:9001" }))).toMatch(/turned off/);
    expect(renderText(await run("character", { name: "Aria Stonefield", show: "upgrades" }))).toMatch(/turned off/);
  });

  it("shows the gear card with its pages and a pick list of worn items", async () => {
    await run("settings", { name: "Aria Stonefield" }, "character");
    const r = await run("character");
    expect(r.embeds[0]?.image).toBe("character.png");
    expect(r.files?.[0]?.data.length).toBeGreaterThan(5_000);
    expect(ids(r)).toEqual(expect.arrayContaining([cid("ch", "a", "aria-stonefield"), cid("ch", "u", "aria-stonefield")]));
    // The shirt is not a gear slot.
    expect(select(r, "is")?.options.map((o) => o.label)).toEqual(["Worn Belt"]);
    const about = await click(cid("ch", "a", "aria-stonefield"));
    expect(renderText(about)).toMatch(/1 quests done, 1 in the log/);
    expect(renderText(await click(cid("m", "character")))).toMatch(/Aria Stonefield/);
  });

  it("finds upgrades on the auction house and from quests not yet done", async () => {
    const items = [gear(listedId, "Ore Girdle", 6, 9), gear(9100, "Miller's Belt", 6, 7), gear(9101, "Old Reward", 7, 50), gear(9102, "Alliance Boots", 8, 50)];
    await saveGear(h.db, { items: new Map(items.map((i) => [i.id, i])), suffixes: new Map() }, NOW);
    const quests = [quest(1, "A Torn Map"), quest(2, "The Old Mill", { needsAny: [1] }), quest(3, "Miller's Revenge", { needsAny: [2], type: "Elite" }), quest(4, "For the Alliance", { side: "alliance" }), quest(5, "A Strange Note", { starts: [{ kind: "item", id: 9200, name: "Crumpled Note", zone: null, x: null, y: null }] })];
    const sources: [number, ItemSources][] = [
      [9100, from("Miller's Belt", { quests: [{ id: 3, choice: true, blizzard: true }], vendors: { total: 1, top: [{ kind: "npc", id: 1, name: "Belt Seller", zone: "Elm Forest", x: 1, y: 2 }] } })],
      [9101, from("Old Reward", { quests: [{ id: 1, choice: false, blizzard: true }] })],
      [9102, from("Alliance Boots", { quests: [{ id: 4, choice: false, blizzard: true }] })],
      [9200, from("Crumpled Note", { drops: { total: 3, top: [{ kind: "npc", id: 14, name: "Mill Rat", level: 13, zone: "Mill Cellar", x: null, y: null }] }, startsQuest: 5 })],
      [9201, from("Strange Ring", { quests: [{ id: 5, choice: false, blizzard: true }] })],
    ];
    await saveSources(h.db, { quests: new Map(quests.map((q) => [q.id, q])), items: new Map(sources) }, NOW);

    const r = await run("character", { show: "upgrades" });
    expect(r.embeds[0]?.image).toBe("upgrades.png");
    expect(select(r, "io")?.options.map((o) => o.label)).toEqual(["Ore Girdle"]);
    // Finished quests and the other faction's are left out.
    expect(select(r, "is")?.options.map((o) => o.label)).toEqual(["Miller's Belt"]);
    expect(renderText(r)).toMatch(/rough guide/);
  });

  it("holds back what the tracked gold can't buy", async () => {
    await run("settings", { amount: "1c" }, "cash");
    const r = await run("character", { show: "upgrades" });
    expect(renderText(r)).toMatch(/When you have more gold[\s\S]*Ore Girdle/);
    await run("settings", { amount: "50g" }, "cash");
    expect(renderText(await run("character", { show: "upgrades" }))).not.toMatch(/When you have more gold/);
  });

  it("uses Blizzard's exact numbers when it has the item", async () => {
    const detail = { id: listedId, name: "Ore Girdle", kind: "WAIST", itemClass: 4, subclass: 3, quality: 2, stats: { strength: 1 }, armor: 10, dps: 0, enchants: [], effects: [] };
    const r = await execute({ ...env, itemDetails: { detail: async (id) => (id === listedId ? detail : null) } }, { name: "character", options: { show: "upgrades" }, interactionId: "sheet-exact", caller });
    expect(select(r, "io")).toBeUndefined();
  });

  it("opens a quest item on its whole chain, marking where you are", async () => {
    const r = await click(cid("is"), ["9100"]);
    const text = renderText(r);
    expect(text).toMatch(/Miller's Belt\*\* comes from the quest \*\*Miller's Revenge/);
    const steps = text.split("\n").filter((l) => /^(✅|📖|⭐|▫️) \d/.test(l));
    expect(steps).toEqual([
      "✅ 1. **A Torn Map** (lvl 38): Miller Jo, Elm Forest 30.0, 40.5",
      "📖 2. **The Old Mill** (lvl 38): Miller Jo, Elm Forest 30.0, 40.5",
      "⭐ 3. **Miller's Revenge** (lvl 38 · Elite): Miller Jo, Elm Forest 30.0, 40.5",
    ]);
    expect(text).toMatch(/Next for you: \*\*The Old Mill\*\* \(in your log\)/);
    expect(r.embeds[0]?.image).toBe("quest-chain.png");
    // Every source, and back to the chain.
    const all = await click(cid("ib", 9100));
    expect(all.embeds[0]?.image).toBe("source.png");
    expect(select(all, "qc")?.options[0]?.value).toBe("3:9100");
    expect(renderText(await click(cid("qc"), ["3:9100"]))).toMatch(/Miller's Belt/);
  });

  it("says where the item that starts a chain is found", async () => {
    const r = await run("source", { item: "Strange Ring" });
    expect(ids(r)).toContain(cid("is", 9200));
    expect(renderText(r)).toMatch(/starts from the item Crumpled Note/);
    expect(renderText(await click(cid("is", 9200)))).toMatch(/starts the quest \*\*A Strange Note/);
  });

  it("finds items and quests by name", async () => {
    expect(await autocomplete(env, "source", "miller")).toEqual(expect.arrayContaining([{ name: "Miller's Belt", value: "item:9100" }, { name: "❗ Miller's Revenge (quest · level 38)", value: "quest:3" }]));
    const pick = await run("source", { item: "miller" });
    expect(select(pick, "so")?.options).toHaveLength(2);
    expect(renderText(await click(cid("so"), ["quest:3"]))).toMatch(/Miller's Revenge/);
    expect(renderText(await run("source", { item: "zzzz nothing" }))).toMatch(/No item or quest matches/);
    // On the auction house, but nothing is known about it.
    expect(renderText(await run("source", { item: `item:${listedId}` }))).toMatch(/On the auction house from/);
    const other = await run("source", { item: "quest:4" });
    expect(renderText(other)).toMatch(/can't do it: Alliance only/);
  });

  it("lists every worn item with what it gives", async () => {
    const r = await run("character", { show: "items" });
    expect(r.embeds[0]?.image).toBe("character.png");
    expect(ids(r)).toContain(cid("is"));
    expect((r.controls ?? [])[0]!.map((c) => c.kind === "button" && c.label)).toEqual(["Gear", "Item stats", "Talents & rep", "Upgrades", "Share"]);
    const item = (x: Partial<WornItem>): WornItem => ({ id: 1, name: "Wrench", slot: "MAIN_HAND", kind: "WEAPON", itemClass: 2, subclass: 4, quality: 3, stats: { strength: 5 }, armor: 0, dps: 14.4, enchants: [], effects: [], set: null, ...x });
    const facts = wornFacts(item({ damage: [17, 32], speed: 1.7, requiredLevel: 17, effects: ["Equip: Sparks."] }), gear(1, "Wrench", 21, 99, { itemLevel: 22, effects: ["Equip: Old text."] }));
    // Blizzard's numbers win; the tables only fill in the item level.
    expect(facts).toMatchObject({ kind: "One-hand mace · item level 22 · requires level 17", weapon: "14.4 dps · 17–32 damage · speed 1.7", stats: ["+5 strength"], effects: ["Equip: Sparks."], note: null });
    const svg = wornCardSvg({ name: "A", className: "warrior", line: "", totals: ["+5 strength"], items: [{ name: "Wrench", icon: null, facts, enchants: ["Stamina +4"] }], sets: [{ name: "Kit (2/3)", bonuses: [{ pieces: 2, text: "+100 Armor.", on: true }] }], footer: "f" });
    for (const words of ["Enchant: Stamina +4", "Equip: Sparks.", "(2) +100 Armor.", "without enchants"]) expect(svg).toContain(words);
  });

  it("draws the talent trees, and falls back to names without them", async () => {
    const node = (id: number, name: string, row: number, unlocks: number[] = []) => ({ id, name, row, col: 1, maxRank: 5, icon: null, unlocks });
    const trees = [{ id: 1, name: "Arms", nodes: [node(70, "Deflect", 0)] }, { id: 2, name: "Fury", nodes: [node(71, "Cruelty", 0, [72]), node(72, "Rage", 2)] }];
    const about = (talents?: TalentSource) => execute({ ...env, talents }, { name: "character", options: { show: "about" }, interactionId: `sheet-${++n}`, caller });
    const size = (r: Reply) => r.files![0]!.data.readUInt32BE(20);
    const plain = await about();
    const drawn = await about({ trees: async () => trees });
    expect(size(drawn)).not.toBe(size(plain));
    // Slow or failing pages, or a talent the trees don't have, leave the list of names.
    expect(size(await about({ trees: () => Promise.reject(new Error("down")) }))).toBe(size(plain));
    expect(size(await about({ trees: async () => [trees[0]!] }))).toBe(size(plain));
    const svg = talentPanels(0, 0, 1100, [{ name: "Fury", points: 5, nodes: [{ ...node(71, "Cruelty", 0, [72]), rank: 5, image: null }, { ...node(72, "Rage", 2), rank: 0, image: null }] }]).svg;
    expect(svg).toContain("5/5");
    expect(svg).not.toContain("0/5");
    expect(svg.match(/<path [^>]*stroke-width="6"/g)).toHaveLength(1);

    const menu = select(drawn, "ct")!;
    expect(menu.options).toMatchObject([{ label: "Cruelty 5", value: "71", description: "More crit." }]);
    expect(renderText(await click(cid("ct", "aria-stonefield"), ["71"]))).toMatch(/Cruelty[\s\S]*Fury · 5 points[\s\S]*More crit\./);
    expect(renderText(await click(cid("ct", "aria-stonefield"), ["999"]))).toMatch(/doesn't have that talent any more/);
  });

  it("shares each page of a character, and never the gold you track", async () => {
    for (const [show, code] of [["gear", "g"], ["items", "i"], ["about", "a"], ["upgrades", "u"]] as const) {
      const id = cid("sh", "char", code, "aria-stonefield");
      expect(ids(await run("character", { show }))).toContain(id);
      const r = await click(id);
      expect(r.ephemeral).toBe(false);
      expect(r.controls).toBeUndefined();
      expect(r.embeds[0]?.footer).toMatch(/^📣 Shared by Player/);
      expect(r.embeds[0]?.image).toBe(show === "upgrades" ? "upgrades.png" : "character.png");
    }
    await run("settings", { amount: "1c" }, "cash");
    expect(renderText(await click(cid("sh", "char", "u", "aria-stonefield")))).not.toMatch(/you track|more gold|afford/);
    await run("settings", { amount: "50g" }, "cash");
    expect(renderText(await click(cid("sh", "char", "u", "aria-stonefield")))).not.toMatch(/you track|50g/);
  });

  it("shares a quest chain and an item's sources without your own progress", async () => {
    const chain = await click(cid("is"), ["9100"]);
    expect(ids(chain)).toContain(cid("sh", "quest", 3, 9100));
    const r = await click(cid("sh", "quest", 3, 9100));
    expect(r.ephemeral).toBe(false);
    expect(r.embeds[0]?.image).toBe("quest-chain.png");
    expect(renderText(r)).toMatch(/Miller's Belt\*\* comes from the quest[\s\S]*A Torn Map/);
    expect(renderText(r)).not.toMatch(/✅|📖|Next for you|in your log/);
    expect(ids(await click(cid("ib", 9100)))).toContain(cid("sh", "source", 9100));
    const source = await click(cid("sh", "source", 9100));
    expect(source).toMatchObject({ ephemeral: false });
    expect(source.embeds[0]?.image).toBe("source.png");
  });

  it("keeps within Discord's limits", () => {
    for (const a of ["ch", "ib", "qc", "so"] as const) expect(responseMode(a)).toBe("update");
    expect(responseMode("is")).toBe("new");
    expect(parseCid(cid("ch", "u", "aria-stonefield"))).toEqual({ action: "ch", args: ["u", "aria-stonefield"] });
    expect(helpChoices().length).toBeLessThanOrEqual(25);
    expect(COMMANDS.find((c) => c.name === "help")!.options![0]!.choices!.length).toBeLessThanOrEqual(25);
    for (const c of COMMANDS) expect(c.description.length, c.name).toBeLessThanOrEqual(100);
  });
});
