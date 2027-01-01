import { describe, expect, it } from "vitest";
import { SpellTexts, type EffectCsv } from "@fgl/market";

// Made-up spells in the layout of the game's tables.
const SPELLS: [number, string][] = [
  [1, "Burns the target for $s1 Fire damage and $2s1 more every $2t1 sec for $2d."],
  [2, ""],
  [3, "Restores $o1 health over $d."],
  [4, "Raises crit by ${$s1/10}.1% and holds $n $lcharge:charges;."],
  [5, "Deals $?s123[more][less] damage."],
  [6, "Slows enemies within $a1 yards by $/2;s1%."],
  [7, "Heals for $s1."],
];
const part = (spell: number, base: number, x: { variance?: number; period?: number; radius?: number } = {}) => `${spell},0,${base},${x.variance ?? 0},${x.period ?? 0},${x.radius ?? 0},0,0,0,0,0`;
const CSV: EffectCsv = {
  itemEffect: ["ID,LegacySlotIndex,TriggerType,CoolDownMSec,CategoryCoolDownMSec,SpellID", "10,1,2,-1,-1,1", "11,0,0,90000,-1,3", "12,0,1,0,0,4", "13,0,1,0,0,5", "14,0,1,0,0,6", "15,0,0,-1,-1,7"].join("\n"),
  itemXItemEffect: "ID,ItemEffectID,ItemID\n1,10,100\n2,11,100\n3,12,101\n4,13,102\n5,14,102\n6,15,103",
  spell: `ID,Description_lang\n${SPELLS.map(([id, t]) => `${id},"${t}"`).join("\n")}`,
  spellEffect: ["SpellID,EffectIndex,EffectBasePointsF,Variance,EffectAuraPeriod,EffectRadiusIndex_0,EffectRadiusIndex_1,EffectChainTargets,EffectAmplitude,EffectTriggerSpell,DifficultyID", part(1, 100, { variance: 0.5 }), part(2, 9, { period: 3000 }), part(3, 50, { period: 5000 }), part(4, 15), part(6, -40, { radius: 8 }), part(7, 1200)].join("\n"),
  spellMisc: "SpellID,DurationIndex,RangeIndex\n2,1,0\n3,2,0",
  spellDuration: "ID,Duration\n1,12000\n2,60000",
  spellRadius: "ID,Radius\n8,10",
  spellRange: "ID,RangeMax_0\n1,30",
  spellAuraOptions: "SpellID,ProcChance,ProcCharges,CumulativeAura,ProcCategoryRecovery\n4,0,3,0,0",
  spellCooldowns: "SpellID,RecoveryTime,CategoryRecoveryTime\n7,7200000,0",
  itemSetSpell: "ID,SpellID,Threshold,ItemSetID\n1,7,4,9\n2,6,2,9\n3,5,3,9",
};

describe("item effects from the game's spell tables", () => {
  it("fills in sizes, times and other spells' numbers, in tooltip order", async () => {
    const t = await SpellTexts.load(CSV);
    expect(t.forItem(100)).toEqual({
      effects: ["Use: Restores 600 health over 1 min. (1 Min 30 Sec Cooldown)", "Chance on hit: Burns the target for 75 to 125 Fire damage and 9 more every 3 sec for 12 sec."],
      unread: false,
    });
    expect(t.forItem(101).effects).toEqual(["Equip: Raises crit by 1.5% and holds 3 charges."]);
    // The spell's own cooldown stands in when the item names none.
    expect(t.forItem(103).effects).toEqual(["Use: Heals for 1,200. (2 Hr Cooldown)"]);
    expect(t.forItem(999)).toEqual({ effects: [], unread: false });
  });

  it("leaves out a text it can't work out, and says so", async () => {
    const t = await SpellTexts.load(CSV);
    expect(t.forItem(102)).toEqual({ effects: ["Equip: Slows enemies within 10 yards by 20%."], unread: true });
  });

  it("lists set bonuses by pieces worn", async () => {
    const t = await SpellTexts.load(CSV);
    expect(t.forSet(9)).toEqual([{ pieces: 2, text: "Slows enemies within 10 yards by 20%." }, { pieces: 4, text: "Heals for 1,200." }]);
  });

  it("refuses a table whose columns changed", async () => {
    await expect(SpellTexts.load({ ...CSV, spell: "ID,Foo\n1,x" })).rejects.toThrow(/Description_lang/);
  });
});
