import { inParallel, type GearDetail, type GearItem, type ItemDetailSource, type Stats, type WornItem } from "@fgl/market";
import { coinText } from "./card";

/** What an item gives when worn, in words: for browsing by stats and for an item opened from there. */

const STAT_LABEL: Record<string, string> = {
  dps: "weapon dps", attackPower: "attack power", rangedAttackPower: "ranged attack", spellPower: "spell power", spellDamage: "spell damage", healing: "healing", manaRegen: "mana/5s", healthRegen: "health/5s",
  spellPenetration: "spell pen", blockValue: "block value", bonusArmor: "bonus armor",
};
export const statLabel = (k: string) => STAT_LABEL[k] ?? k.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);

/** Main stats first, as in the game. */
const FIRST = ["strength", "agility", "stamina", "intellect", "spirit"];
export function statList(stats: Stats): string[] {
  const rank = (k: string) => (FIRST.includes(k) ? FIRST.indexOf(k) : FIRST.length);
  return Object.entries(stats)
    .filter(([, v]) => v)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([k, v]) => `${v > 0 ? "+" : "−"}${Math.abs(v)} ${statLabel(k)}`);
}

const SLOT: Record<number, string> = {
  1: "Head", 2: "Neck", 3: "Shoulders", 4: "Shirt", 5: "Chest", 6: "Waist", 7: "Legs", 8: "Feet", 9: "Wrist", 10: "Hands", 11: "Ring", 12: "Trinket", 13: "One-hand", 14: "Shield", 15: "Ranged", 16: "Back",
  17: "Two-hand", 19: "Tabard", 20: "Chest", 21: "Main hand", 22: "Off hand", 23: "Held in off hand", 25: "Thrown", 26: "Ranged", 28: "Relic",
};
const ARMOR = ["", "Cloth", "Leather", "Mail", "Plate"];
const WEAPON: Record<number, string> = { 0: "axe", 1: "axe", 2: "bow", 3: "gun", 4: "mace", 5: "mace", 6: "polearm", 7: "sword", 8: "sword", 10: "staff", 13: "fist weapon", 15: "dagger", 16: "", 18: "crossbow", 19: "wand", 20: "fishing pole" };
/** Slots where "Cloth" or "Plate" says nothing (every cloak is cloth). */
const NO_MATERIAL = new Set([2, 4, 11, 12, 14, 16, 19, 23, 28]);
const BOWS = new Set([2, 3, 18, 19]);

export interface GearFacts {
  quality: number;
  /** "Two-hand sword · item level 45 · requires level 40", armor with its armor value. */
  kind: string;
  /** Weapons: "42.0 dps · 101–152 damage · speed 3.0"; empty for anything else. */
  weapon: string;
  /** "+19 strength", "+10 stamina"…; empty when none or not known. */
  stats: string[];
  /** Random suffixes listed now, cheapest first. */
  versions: { suffix: string; stats: string[]; price: number }[];
  effects: string[];
  set: { name: string; bonuses: string[] } | null;
  flavor: string | null;
  /** What to be careful about. */
  note: string | null;
}

/** The game's class numbers; an item's mask has bit (number − 1) for each class that can wear it. */
const CLASSES: [number, string][] = [[1, "Warrior"], [2, "Paladin"], [3, "Hunter"], [4, "Rogue"], [5, "Priest"], [7, "Shaman"], [8, "Mage"], [9, "Warlock"], [11, "Druid"]];
function classNames(mask: number): string {
  const can = CLASSES.filter(([n]) => mask & (1 << (n - 1)));
  return can.length && can.length < CLASSES.length ? `${can.map(([, name]) => name).join(", ")} only` : "";
}

type Exact = Awaited<ReturnType<ItemDetailSource["detail"]>>;

export function gearFacts(d: GearDetail, exact: Exact): GearFacts {
  const i = d.item;
  const weapon = i.itemClass === 2;
  const dps = exact?.dps || i.dps;
  const armor = exact?.armor || i.armor;
  const type = weapon ? (BOWS.has(i.subclass) ? (WEAPON[i.subclass] ?? "") : [SLOT[i.slot], WEAPON[i.subclass]].filter(Boolean).join(" ")) : [NO_MATERIAL.has(i.slot) ? "" : ARMOR[i.subclass], SLOT[i.slot]].filter(Boolean).join(" · ");
  // A Classic item without a Blizzard page: its level and slot give these, and about a third of weapons differ.
  const about = !i.known && !exact && weapon ? "about " : "";
  const speed = exact?.speed ?? i.speed;
  const damage = exact?.damage ?? (weapon && dps && i.speed && i.spread !== undefined ? [1 - i.spread / 2, 1 + i.spread / 2].map((x) => Math.round(dps * i.speed! * x)) : null);
  const kind = [
    type.charAt(0).toUpperCase() + type.slice(1),
    armor ? `${armor.toLocaleString("en-US")} armor` : "",
    i.itemLevel > 0 ? `item level ${i.itemLevel}` : "",
    // Forever moved this by a level or two on some Classic items without a suffix.
    i.requiredLevel > 1 ? `requires ${!i.known && !exact && !d.versions.length ? "about " : ""}level ${i.requiredLevel}` : "",
    classNames(i.classMask),
  ];
  const numbers = [
    weapon && dps ? `${about}${dps.toFixed(1)} dps` : "",
    damage && !about ? `${damage[0]}–${damage[1]} damage` : "",
    weapon && speed ? `speed ${speed.toFixed(1)}` : "",
  ];
  const stats = [...statList(exact?.stats ?? i.stats), ...(exact?.otherStats ?? [])];
  const effects = exact?.effects.length ? exact.effects : (i.effects ?? []);
  const unread = Boolean(i.unread) && !exact?.effects.length;
  const notes = [
    !i.known && !exact && !d.versions.length ? "Its Forever stats aren't published." : "",
    unread ? "It also has an effect the bot can't read." : "",
  ];
  return {
    quality: i.quality,
    kind: kind.filter(Boolean).join(" · "),
    weapon: numbers.filter(Boolean).join(" · "),
    stats: d.versions.length ? [] : stats,
    versions: d.versions.map((v) => ({ suffix: v.suffix, stats: statList(v.stats), price: v.price })),
    effects,
    set: i.set ? { name: i.set.name, bonuses: i.set.bonuses.map((b) => `(${b.pieces}) ${b.text}`) } : null,
    flavor: i.flavor ?? null,
    note: notes.filter(Boolean).join(" ") || null,
  };
}

const SLOT_OF: Record<string, number> = {
  HEAD: 1, NECK: 2, SHOULDER: 3, BODY: 4, CHEST: 5, WAIST: 6, LEGS: 7, FEET: 8, WRIST: 9, HAND: 10, FINGER: 11, TRINKET: 12, WEAPON: 13, SHIELD: 14, RANGED: 15, CLOAK: 16,
  TWOHWEAPON: 17, TABARD: 19, ROBE: 20, WEAPONMAINHAND: 21, WEAPONOFFHAND: 22, HOLDABLE: 23, THROWN: 25, RANGEDRIGHT: 26, RELIC: 28,
};
/** A new item the game's tables don't have yet, from its Blizzard page alone. */
const fromPage = (e: NonNullable<Exact>): GearItem => ({ id: e.id, name: e.name, itemClass: e.itemClass, subclass: e.subclass, slot: SLOT_OF[e.kind] ?? 0, quality: e.quality, itemLevel: e.itemLevel ?? 0, requiredLevel: e.requiredLevel ?? 0, classMask: -1, armor: e.armor, dps: e.dps, stats: e.stats, budget: 0, known: true });

/** A worn item: Blizzard's own numbers, with item level and class limits from the game's tables where the page leaves them out. */
export function wornFacts(w: WornItem, known?: GearItem): GearFacts {
  const page = fromPage(w);
  const item = { ...page, itemLevel: page.itemLevel || (known?.itemLevel ?? 0), requiredLevel: page.requiredLevel || (known?.requiredLevel ?? 0), classMask: known?.classMask ?? -1 };
  return gearFacts({ item, versions: [] }, w);
}

/** Blizzard's item pages get this long in total; the worked-out numbers stand in for slow ones. */
const PAGE_WAIT_MS = 2_500;

export async function readFacts(source: ItemDetailSource | undefined, ids: number[], details: ReadonlyMap<number, GearDetail>): Promise<Map<number, GearFacts>> {
  const late = new Promise<null>((r) => setTimeout(() => r(null), PAGE_WAIT_MS).unref());
  // A Classic item has no page to ask for.
  const exact = await inParallel(ids, 10, async (id) => (source && details.get(id)?.item.known !== false ? Promise.race([source.detail(id).catch(() => null), late]) : null));
  return new Map(
    ids.flatMap((id, n): [number, GearFacts][] => {
      const e = exact[n] ?? null;
      const d = details.get(id) ?? (e ? { item: fromPage(e), versions: [] } : null);
      return d ? [[id, gearFacts(d, e)]] : [];
    }),
  );
}

/** Everything about one item, for the card that opens from a stats list. */
export function factsText(name: string, f: GearFacts): string {
  const shown = f.versions.slice(0, 12);
  return [
    `📊 **${name}**`,
    f.kind,
    f.weapon,
    f.stats.length > 0 && f.stats.join(", "),
    ...f.effects.map((e) => `🟢 ${e}`),
    shown.length > 0 && `**Versions listed now**\n${shown.map((v) => `• ${v.suffix}: ${v.stats.join(", ")} · ${coinText(v.price)}`).join("\n")}${f.versions.length > shown.length ? `\n…and ${f.versions.length - shown.length} more` : ""}`,
    f.set && `**Set: ${f.set.name}**${f.set.bonuses.length ? `\n${f.set.bonuses.map((b) => `• ${b}`).join("\n")}` : ""}`,
    f.flavor && `*"${f.flavor}"*`,
    f.note && `-# ${f.note}`,
  ]
    .filter(Boolean)
    .join("\n");
}
