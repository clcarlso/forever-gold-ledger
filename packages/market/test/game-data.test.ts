import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import {
  QUESTIE_FILES,
  QUESTIE_ZONES,
  QuestBook,
  auctionCandidate,
  bestPerSlot,
  buildGear,
  buildSources,
  compareGear,
  itemSourcesOf,
  joinQuestie,
  parseBlizzardQuest,
  parseSheet,
  questBook,
  readLuaTable,
  roleFor,
  saveGear,
  searchSources,
  syncGear,
  syncSources,
  usableGear,
  variantBonuses,
  withSuffixes,
  type CharacterSheet,
  type GearCsv,
  type GearItem,
  type QuestSource,
} from "@fgl/market";

// Made-up quests in the layout QuestieDB uses (none of its data is copied here).
const columns = (names: string[]) => names.map((n, i) => `    ['${n}'] = ${i + 1}, -- x`).join("\n");
const raw = (kind: string, names: string[], rows: string) => `QuestieDB.${kind}Keys = {\n${columns(names)}\n}\n\nQuestieDB.${kind}Data = [[return {\n${rows}\n}]]\n`;
const correction = (body: string) => `local X = {}\nfunction X:Load()\n    local questKeys = QuestieDB.questKeys\n    return {\n${body}\n    }\nend\n`;
const files = (() => {
  const m = new Map<string, string>(QUESTIE_FILES.map((f) => [f.path, correction("")]));
  m.set(QUESTIE_ZONES, `constants.zoneIDs = {\n    ELM_FOREST = 901,\n}\n`);
  m.set("data/Forever/foreverQuestDB.lua", raw("quest", ["name", "startedBy", "finishedBy", "requiredLevel", "questLevel", "requiredRaces", "requiredClasses", "preQuestGroup", "preQuestSingle", "zoneOrSort", "nextQuestInChain", "parentQuest", "breadcrumbForQuestId"], [
    `[1] = {"A Torn Map",{{11}},{{12}},10,12,0,0,nil,nil,901,2},`,
    `[2] = {"The Old Mill",{{12}},{{12}},10,13,0,0,nil,{1},901,3},`,
    `[3] = {"Miller's Revenge",{{12}},{{12}},10,15,0,0,nil,{2},901},`,
    `[4] = {"Talk to the Miller",{{13}},{{11}},10,12,0,0,nil,nil,901,nil,nil,1},`,
    `[6] = {"<NYI> Lost Idea",nil,nil,10,12},`,
    `[5] = {"For the Horde Only",{{11}},{{11}},1,5,2,0,nil,nil,901},`,
  ].join("\n")));
  m.set("data/Forever/foreverNpcDB.lua", raw("npc", ["name", "minLevel", "maxLevel", "spawns", "zoneID"], [`[11] = {'Old Tam',20,20,{[901]={{10.5,20.25}}},901},`, `[12] = {'Miller Jo',22,22,{[901]={{30,40}}},901},`, `[13] = {'Town Crier',5,5,nil,901},`, `[14] = {'Mill Rat',12,13,{[902]={{-1,-1}}},902},`].join("\n")));
  m.set("data/Forever/foreverItemDB.lua", raw("item", ["name", "npcDrops", "objectDrops", "itemDrops", "startQuest", "questRewards", "vendors"], [`[7001] = {'Miller\\'s Belt',nil,nil,nil,nil,{3}},`, `[7002] = {'Rat Tail',{14}},`, `[7003] = {'Plain Stick'},`, `[7004] = {'Never Given',nil,nil,nil,nil,{6}},`].join("\n")));
  m.set("data/Forever/foreverObjectDB.lua", raw("object", ["name", "spawns", "zoneID"], `[1] = {"Crate",nil,901},`));
  // A later fix moves the last quest's giver.
  m.set("src/corrections/Forever/legacy/classicQuestFixes.lua", correction(`        [3] = {\n            [questKeys.startedBy] = {{11}},\n            [questKeys.zoneOrSort] = zoneIDs.ELM_FOREST,\n        },`));
  return m;
})();
const AREAS = new Map([[901, "Elm Forest"], [902, "Mill Cellar"]]);

describe("QuestieDB reader", () => {
  it("reads Lua tables without running them", () => {
    const t = readLuaTable(`return { [5] = {"a\\"b", nil, {1, 2.5}}, name = 'x', fn = someCall(1) }`, 0, () => undefined);
    expect(t.keys.get("name")).toBe("x");
    const five = t.keys.get(5) as { list: unknown[] };
    expect(five.list[0]).toBe('a"b');
  });

  it("joins tables and fixes into quests, places and item sources", async () => {
    const s = buildSources(await joinQuestie(files), AREAS, []);
    expect(s.quests.get(3)).toMatchObject({ name: "Miller's Revenge", level: 15, zone: "Elm Forest", starts: [{ name: "Old Tam", zone: "Elm Forest", x: 10.5, y: 20.25 }] });
    expect(s.quests.get(5)?.side).toBe("horde");
    expect(s.items.get(7001)?.quests).toEqual([{ id: 3, choice: null, blizzard: false }]);
    // -1, -1 means somewhere inside: no coordinates.
    expect(s.items.get(7002)?.drops).toMatchObject({ total: 1, top: [{ name: "Mill Rat", zone: "Mill Cellar", x: null, y: null }] });
    expect(s.items.has(7003)).toBe(false);
    // A quest that never made it into the game, and its reward.
    expect(s.quests.has(6)).toBe(false);
    expect(s.items.has(7004)).toBe(false);
  });

  it("adds rewards and facts from Blizzard's quest pages", async () => {
    const page = parseBlizzardQuest({ id: 3, title: "Miller's Revenge", type: { name: "Elite" }, rewards: { items: { choice_of: [{ item: { id: 7009, name: "Mill Ring" } }] } } });
    const s = buildSources(await joinQuestie(files), AREAS, [page!]);
    expect(s.quests.get(3)?.type).toBe("Elite");
    expect(s.items.get(7009)).toMatchObject({ name: "Mill Ring", quests: [{ id: 3, choice: true, blizzard: true }] });
    expect(parseBlizzardQuest({ id: 9, title: 'The "Chow" Quest (123)aa' })).toBeNull();
  });
});

describe("quest chains", () => {
  const viewer = { side: "horde" as const, className: "warrior" };

  it("lists the whole chain from where it begins, whichever quest is asked for", async () => {
    const book = new QuestBook(buildSources(await joinQuestie(files), AREAS, []).quests);
    for (const id of [1, 2, 3]) expect(book.chain(id, viewer).steps.map((s) => s.quest.id), String(id)).toEqual([4, 1, 2, 3]);
    const { steps } = book.chain(2, viewer);
    expect(steps.map((s) => s.where)).toEqual(["before", "before", "this", "after"]);
    // The pointer quest can be skipped; the chain proper begins after it.
    expect(steps.map((s) => s.optional)).toEqual([true, false, false, false]);
  });

  it("leaves out quests of the other faction and survives loops", () => {
    const q = (id: number, x: object) => ({ id, name: `Q${id}`, level: 1, minLevel: 1, side: null, classes: null, zone: null, type: null, starts: [], ends: [], needsAll: [], needsAny: [], next: null, leadsTo: null, ...x });
    const book = new QuestBook(new Map([q(1, { side: "alliance" }), q(2, { side: "horde" }), q(3, { needsAny: [1, 2] }), q(4, { needsAll: [5] }), q(5, { needsAll: [4] })].map((x) => [x.id, x])));
    expect(book.chain(3, viewer).steps.map((s) => s.quest.id)).toEqual([2, 3]);
    const both = book.chain(3, { side: null, className: null }).steps;
    expect(both.map((s) => s.quest.id)).toEqual([1, 3]);
    expect(both[0]!.or.map((o) => o.id)).toEqual([2]);
    // One already done is the one that is followed.
    expect(book.chain(3, { side: null, className: null }, new Set([2])).steps[0]!.quest.id).toBe(2);
    expect(book.chain(4, viewer).steps.map((s) => s.quest.id)).toEqual([5, 4]);
  });
});

const sparse = (rows: string[]) =>
  ["ID,Display_lang,InventoryType,ItemLevel,RequiredLevel,OverallQualityID,AllowableClass,RequiredSkill,MinFactionID,RequiredPVPRank,Description_lang,ItemSet,ItemDelay,DmgVariance,Flags_4," + Array.from({ length: 10 }, (_, i) => `StatPercentEditor_${i},StatModifier_bonusStat_${i}`).join(","), ...rows].join("\n");
const none = (n: number) => Array.from({ length: n }, () => "0,-1").join(",");
const GEAR: GearCsv = {
  // Belt: 50% of the budget in strength, 25% in stamina.
  itemSparse: sparse([`100,Forged Belt,6,40,35,2,-1,0,0,0,,0,0,0,0,5000,4,2500,7,${none(8)}`, `101,Guild Cloak,16,40,35,2,-1,0,72,0,,0,0,0,0,${none(10)}`]),
  classicItemSparse: sparse([`200,Plain Helm,1,40,35,2,-1,0,0,0,,0,0,0,0,${none(10)}`, `201,Classic Chest,5,40,35,2,-1,0,0,0,,0,0,0,0,5000,4,${none(9)}`]),
  item: "ID,ClassID,SubclassID\n100,4,3\n101,4,1\n200,4,3\n201,4,3",
  randPropPoints: "ID,Epic_0,Superior_0,Good_0,Epic_1,Superior_1,Good_1\n40,60,50,40,45,38,30",
  itemBonus: "ID,Value_0,Value_1,ParentItemBonusListID,Type\n1,77,0,500,5\n2,4,6000,500,2\n3,7,6000,500,2\n4,1,1,501,1",
  itemNameDescription: "ID,Description_lang\n77,of the Bear",
  armorTotal: "ID,ItemLevel,Cloth,Leather,Mail,Plate\n1,40,100,200,400,700",
  armorQuality: "ID,Qualitymod_2,Qualitymod_3\n40,1,1.1",
  armorShield: "ID,ItemLevel,Quality_2\n1,40,900",
  armorLocation: "ID,Clothmodifier,Leathermodifier,Chainmodifier,Platemodifier\n1,0.1,0.1,0.13,0.13\n5,0.16,0.16,0.16,0.16\n6,0.09,0.09,0.09,0.09",
  damageOneHand: "ID,ItemLevel,Quality_2\n1,40,25",
  damageTwoHand: "ID,ItemLevel,Quality_2\n1,40,33",
  damageRanged: "ID,ItemLevel,Quality_2\n1,40,20",
  damageWand: "ID,ItemLevel,Quality_2\n1,40,40",
  itemSet: "ID,Name_lang\n9,Forgeborn",
};

describe("gear stats from the game's tables", () => {
  it("turns budget shares into stats and armor", async () => {
    const g = await buildGear(GEAR);
    expect(g.items.get(100)).toMatchObject({ stats: { strength: 15, stamina: 8 }, armor: 36, known: true });
    // Needs a reputation: shown when browsing, never offered as an upgrade.
    expect(g.items.get(101)).toMatchObject({ showOnly: true });
    expect(g.items.get(100)!.showOnly).toBeUndefined();
  });

  it("judges a Classic item only by its random suffix", async () => {
    const g = await buildGear(GEAR);
    expect(variantBonuses(JSON.stringify([["bonus_lists", [500]]]))).toEqual([500]);
    expect(variantBonuses("")).toEqual([]);
    expect(withSuffixes(g.items.get(200)!, [500], g.suffixes)).toEqual({ name: "Plain Helm of the Bear", stats: { strength: 24, stamina: 24 }, known: true });
    expect(withSuffixes(g.items.get(201)!, [], g.suffixes)).toMatchObject({ known: false, stats: {} });
  });

  it("reads weapon speed, and lowers the damage of caster weapons", async () => {
    const weapon = (id: number, slot: number, flags: number) => `${id},Blade ${id},${slot},40,35,2,-1,0,0,0,"A fine blade.",9,2600,0.6,${flags},${none(10)}`;
    const head = sparse([]);
    const g = await buildGear({ ...GEAR, itemSparse: [head, weapon(300, 21, 0), weapon(301, 21, 0x100), weapon(302, 17, 0x100), weapon(303, 26, 0)].join("\n"), classicItemSparse: head, item: "ID,ClassID,SubclassID\n300,2,7\n301,2,7\n302,2,10\n303,2,19" });
    expect([300, 301, 302, 303].map((id) => g.items.get(id)!.dps)).toEqual([25, 16.5, 24.4, 40]);
    expect(g.items.get(300)).toMatchObject({ speed: 2.6, spread: 0.6, flavor: "A fine blade.", set: { name: "Forgeborn", bonuses: [] } });
  });

  it("refuses a table whose columns changed", async () => {
    await expect(buildGear({ ...GEAR, item: "ID,Foo\n1,2" })).rejects.toThrow(/ClassID/);
  });
});

const worn = (slot: string, name: string, stats: Record<string, number>, x: object = {}) => ({ id: name.length * 1000, name, slot, kind: "", itemClass: 4, subclass: 0, quality: 2, stats, armor: 0, dps: 0, enchants: [], effects: [], set: null, ...x });
const sheetWith = (gear: ReturnType<typeof worn>[]): CharacterSheet => ({ ...parseSheet("x", { summary: { name: "X", level: 46, character_class: { name: "Warrior" } }, equipment: {}, statistics: {}, specializations: {}, professions: {}, reputations: {}, quests: {}, completed: {}, media: {} }), gear });
const gear = (id: number, slot: number, stats: Record<string, number>, x: Partial<GearItem> = {}): GearItem => ({ id, name: `Item ${id}`, itemClass: 4, subclass: 0, slot, quality: 2, itemLevel: 45, requiredLevel: 40, classMask: -1, armor: 0, dps: 0, stats, budget: 0, known: true, ...x });
const auction = (item: GearItem, price = 100) => auctionCandidate({ item, name: item.name, stats: item.stats, known: true, price });

describe("gear upgrades", () => {
  const fury = roleFor("warrior", "Fury")!;
  const prot = roleFor("warrior", "Protection")!;

  it("replaces the weaker ring and fills an empty finger first", () => {
    const two = sheetWith([worn("FINGER_1", "Good Ring", { strength: 10 }), worn("FINGER_2", "Bad", { strength: 2 })]);
    const up = compareGear(two, fury, auction(gear(1, 11, { strength: 8 })))!;
    expect(up.replaces.map((w) => w.name)).toEqual(["Bad"]);
    expect(up.changes[0]).toEqual({ stat: "strength", by: 6 });
    expect(compareGear(sheetWith([worn("FINGER_1", "Good Ring", { strength: 10 })]), fury, auction(gear(1, 11, { strength: 4 })))).toMatchObject({ replaces: [], gainPercent: null });
  });

  it("weighs a two-hander against both hands, and never offers one to a shield tank", () => {
    const s = sheetWith([worn("MAIN_HAND", "Sword", { strength: 4 }, { itemClass: 2, kind: "WEAPON", dps: 25 }), worn("OFF_HAND", "Axe", { strength: 4 }, { itemClass: 2, kind: "WEAPON", dps: 20 })]);
    const big = auction(gear(2, 17, { strength: 30 }, { itemClass: 2, subclass: 8, dps: 40 }));
    expect(compareGear(s, fury, big)?.replaces.map((w) => w.name)).toEqual(["Sword", "Axe"]);
    expect(compareGear(s, prot, big)).toBeNull();
  });

  it("skips items that are worse, too high level or for another class", () => {
    const s = sheetWith([worn("WAIST", "Belt", { strength: 20 })]);
    expect(compareGear(s, fury, auction(gear(3, 6, { strength: 19 })))).toBeNull();
    expect(compareGear(s, fury, auction(gear(3, 6, { strength: 40 }, { requiredLevel: 47 })))).toBeNull();
    expect(compareGear(s, fury, auction(gear(3, 6, { strength: 40 }, { classMask: 128 })))).toBeNull();
    expect(compareGear(s, fury, auction(gear(3, 6, { strength: 40 })))).not.toBeNull();
  });

  it("picks one per slot, and the cheaper of two nearly as good", () => {
    const s = sheetWith([]);
    const ups = [auction(gear(1, 6, { strength: 20 }), 900), auction(gear(2, 6, { strength: 19 }), 100), auction(gear(3, 6, { strength: 5 }), 1)].flatMap((c) => compareGear(s, fury, c) ?? []);
    expect(bestPerSlot(ups).map((u) => u.itemId)).toEqual([2]);
  });

  it("knows who can wear what", () => {
    expect(usableGear("warrior", 39).armor).not.toContain(4);
    expect(usableGear("warrior", 40).armor).toContain(4);
    expect(usableGear("mage", 60)).toMatchObject({ armor: [0, 1] });
    expect(roleFor("tinker", null)).toBeNull();
  });
});

describe("saving and refreshing", () => {
  let h: DbHandle;
  beforeAll(async () => {
    h = await openMigratedDb("pglite://memory");
  });
  afterAll(() => h.close());

  it("downloads once a week, keeps the old data when a download fails, and finds things by name", async () => {
    const t0 = new Date("2027-01-01T00:00:00Z");
    let calls = 0;
    const source: QuestSource = {
      async community() {
        calls++;
        return { questie: await joinQuestie(files), areas: AREAS };
      },
      async blizzard() {
        if (calls === 1) throw new Error("Blizzard is down");
        return [];
      },
    };
    expect(await questBook(h.db)).toBeNull();
    // The community part is kept even when Blizzard fails, and the rest is tried again.
    await expect(syncSources(h.db, source, t0)).rejects.toThrow(/down/);
    expect((await questBook(h.db))?.get(3)?.name).toBe("Miller's Revenge");
    expect(await syncSources(h.db, source, t0)).toMatchObject({ quests: 5, items: 2 });
    expect(await syncSources(h.db, source, new Date("2027-01-05T00:00:00Z"))).toBeNull();
    const broken: QuestSource = { ...source, community: () => Promise.reject(new Error("offline")) };
    await expect(syncSources(h.db, broken, new Date("2027-01-09T00:00:00Z"))).rejects.toThrow(/offline/);
    expect((await itemSourcesOf(h.db, [7001])).get(7001)?.name).toBe("Miller's Belt");

    const hits = await searchSources(h.db, "mill");
    expect(hits.map((x) => `${x.kind}:${x.id}`)).toEqual(["quest:3", "item:7001", "quest:4", "quest:2"].sort((a, b) => hits.findIndex((x) => `${x.kind}:${x.id}` === a) - hits.findIndex((x) => `${x.kind}:${x.id}` === b)));
    expect(hits.slice(0, 2).map((x) => x.name).sort()).toEqual(["Miller's Belt", "Miller's Revenge"]);
    expect(await searchSources(h.db, "100%")).toEqual([]);
  });

  it("stores gear and refreshes it weekly", async () => {
    const g = await buildGear(GEAR);
    await saveGear(h.db, g, new Date("2027-01-01T00:00:00Z"));
    const source = { load: async () => g };
    expect(await syncGear(h.db, source, new Date("2027-01-02T00:00:00Z"))).toBeNull();
    expect(await syncGear(h.db, source, new Date("2027-01-10T00:00:00Z"))).toEqual({ items: 4, suffixes: 1 });
  });
});
