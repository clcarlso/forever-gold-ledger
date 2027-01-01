import { describe, expect, it } from "vitest";
import { BlizzardTalents, parseSheet } from "@fgl/market";

// A made-up class with two trees, in the layout of Blizzard's talent-tree pages.
const href = (path: string) => ({ key: { href: `https://api.test${path}?namespace=static` } });
const node = (id: number, name: string, row: number, col: number, ranks: number, unlocks?: number[]) => ({
  id: 9000 + id,
  display_row: row,
  display_col: col,
  ...(unlocks ? { unlocks: unlocks.map((u) => 9000 + u) } : {}),
  ranks: Array.from({ length: ranks }, (_, i) => ({ rank: i + 1, tooltip: { talent: { id, name }, spell_tooltip: { spell: { id: id + 500, name } } } })),
});
const PAGES: Record<string, unknown> = {
  "/data/wow/talent-tree/index": {
    class_talent_trees: [{ ...href("/data/wow/talent-tree/7"), name: "Tinker" }, { ...href("/data/wow/talent-tree/77"), name: "Bard" }],
    spec_talent_trees: [
      { ...href("/data/wow/talent-tree/7/playable-specialization/2"), name: "Gears" },
      { ...href("/data/wow/talent-tree/7/playable-specialization/1"), name: "Bolts" },
      { ...href("/data/wow/talent-tree/77/playable-specialization/3"), name: "Songs" },
    ],
  },
  "/data/wow/talent-tree/7/playable-specialization/1": { name: "Bolts", playable_specialization: { id: 1 }, spec_talent_nodes: [node(11, "Tight Fit", 1, 2, 5, [12]), node(12, "Overbuilt", 3, 2, 1)] },
  // The middle tree starts at column 7; this one has nothing in its first column.
  "/data/wow/talent-tree/7/playable-specialization/2": { name: "Gears", playable_specialization: { id: 2 }, spec_talent_nodes: [node(21, "Well Oiled", 1, 8, 3)] },
  "/data/wow/media/spell/511": { assets: [{ key: "icon", value: "https://render.worldofwarcraft.com/a.jpg" }] },
};

describe("talent trees", () => {
  const client = (fail = false) => {
    const asked: string[] = [];
    return { asked, get: async (path: string) => (asked.push(path), fail ? Promise.reject(new Error("down")) : path.endsWith("/521") ? Promise.reject(new Error("no icon")) : (PAGES[path] ?? null)) };
  };

  it("lays out a class's trees left to right, with icons and what needs what", async () => {
    const trees = await new BlizzardTalents(client()).trees("tinker");
    expect(trees.map((t) => t.name)).toEqual(["Bolts", "Gears"]);
    expect(trees[0]!.nodes).toEqual([
      { id: 11, name: "Tight Fit", row: 0, col: 1, maxRank: 5, icon: "https://render.worldofwarcraft.com/a.jpg", unlocks: [12] },
      { id: 12, name: "Overbuilt", row: 2, col: 1, maxRank: 1, icon: null, unlocks: [] },
    ]);
    // An icon that fails to load doesn't cost the tree.
    expect(trees[1]!.nodes[0]).toMatchObject({ col: 1, maxRank: 3, icon: null });
  });

  it("keeps trees for a day, but not a failure or an unknown class", async () => {
    let now = new Date("2027-01-01T00:00:00Z");
    const c = client();
    const t = new BlizzardTalents(c, () => now);
    await t.trees("Tinker");
    const first = c.asked.length;
    await t.trees("tinker");
    expect(c.asked).toHaveLength(first);
    now = new Date("2027-01-02T01:00:00Z");
    await t.trees("tinker");
    expect(c.asked).toHaveLength(first * 2);
    expect(await t.trees("nobody")).toEqual([]);
    const down = client(true);
    const d = new BlizzardTalents(down);
    await expect(d.trees("tinker")).rejects.toThrow("down");
    await expect(d.trees("tinker")).rejects.toThrow("down");
    expect(down.asked).toHaveLength(2);
  });
});

describe("worn items and talents on the character pages", () => {
  it("reads weapon numbers, levels, set bonuses and the second talent set", () => {
    const set = { display_string: "Tinker's Kit (2/3)", effects: [{ display_string: "Set: +100 Armor.", required_count: 2, is_active: true }, { display_string: "(3) Set: Sparks fly.", required_count: 3 }] };
    const s = parseSheet("a-b", {
      summary: { name: "A" },
      equipment: { equipped_items: [{ item: { id: 1 }, slot: { type: "MAIN_HAND" }, name: "Wrench", item_class: { id: 2 }, level: { value: 22 }, requirements: { level: { value: 17 } }, weapon: { damage: { min_value: 17, max_value: 32 }, attack_speed: { value: 1700 }, dps: { value: 14.4 } }, set }] },
      specializations: {
        specialization_groups: [
          { specializations: [{ specialization_name: "Gears", spent_points: 9, talents: [] }] },
          { is_active: true, specializations: [{ specialization_name: "Bolts", spent_points: 5, talents: [{ talent: { id: 11, name: "Tight Fit" }, talent_rank: 5, spell_tooltip: { description: "Fits." } }] }] },
        ],
      },
      statistics: {}, professions: {}, reputations: {}, quests: {}, completed: {}, media: {},
    });
    expect(s.gear[0]).toMatchObject({ damage: [17, 32], speed: 1.7, itemLevel: 22, requiredLevel: 17, set: "Tinker's Kit (2/3)", setBonuses: [{ pieces: 2, text: "+100 Armor.", on: true }, { pieces: 3, text: "Sparks fly.", on: false }] });
    expect(s.talents).toEqual([{ name: "Bolts", points: 5, talents: [{ id: 11, name: "Tight Fit", rank: 5, text: "Fits." }] }]);
    expect(s.otherTalents).toMatchObject([{ name: "Gears", points: 9 }]);
  });
});
