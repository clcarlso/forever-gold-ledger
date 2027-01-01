import { csvRecords } from "./vendor-prices";
import { inParallel } from "./blizzard-static";
import { SpellTexts, type EffectCsv } from "./item-effects";

/**
 * Stats of wearable items, worked out from the game's own tables on Wago Tools.
 *
 * Blizzard's item API knows only about half of the gear on the auction house, so
 * stats come from the tables the game client uses: an item names a share of a
 * budget for each stat, and its level, slot and quality set the budget.
 *
 * Checked 2027-01-01 against gear worn by about 200 real characters:
 * - items in Forever's table: 508 of 513 had exactly these stats;
 * - random "of the Bear" style items, which are only in Classic Era's table:
 *   327 of 341. Their base item has no stats; all of them come from the suffix;
 * - other Classic items: only 177 of 660, because Forever changed them. Their
 *   stats are not published anywhere, so they are stored with `known` false.
 */
const WAGO = (table: string, product = "wowf") => `https://wago.tools/db2/${table}/csv?product=${product}`;

/** Stat names by the game's stat number. Only these count toward an item's score. */
export const STAT_BY_ID: Record<number, string> = {
  3: "agility", 4: "strength", 5: "intellect", 6: "spirit", 7: "stamina",
  12: "defense", 13: "dodge", 14: "parry", 15: "block",
  31: "hit", 32: "crit", 36: "haste", 37: "expertise",
  38: "attackPower", 39: "rangedAttackPower",
  41: "healing", 42: "spellDamage", 43: "manaRegen", 45: "spellPower", 46: "healthRegen", 47: "spellPenetration", 48: "blockValue", 50: "bonusArmor",
  51: "fireResistance", 52: "frostResistance", 53: "holyResistance", 54: "shadowResistance", 55: "natureResistance", 56: "arcaneResistance",
  84: "holyDamage", 85: "fireDamage", 86: "natureDamage", 87: "frostDamage", 88: "shadowDamage", 89: "arcaneDamage",
};
export type Stats = Record<string, number>;

export interface GearItem {
  id: number;
  name: string;
  itemClass: number;
  subclass: number;
  /** The game's inventory type (1 head, 2 neck, 3 shoulder…). */
  slot: number;
  quality: number;
  itemLevel: number;
  requiredLevel: number;
  /** Bit per class id (warrior = 1); -1 = every class. */
  classMask: number;
  armor: number;
  /** Weapon damage per second; 0 for anything else. */
  dps: number;
  stats: Stats;
  /** What a suffix's shares are taken of. */
  budget: number;
  /** False: a Classic item Forever may have changed. Only a random suffix on it can be judged. */
  known: boolean;
  /**
   * Shown when browsing but never offered as an upgrade: it needs a profession,
   * a reputation or a PvP rank, or it is a shirt or tabard.
   */
  showOnly?: boolean;
  /** Weapon: seconds per swing, and how far damage varies (0.6 = 30% either way). */
  speed?: number;
  spread?: number;
  /** "Equip:", "Use:" and "Chance on hit:" texts. */
  effects?: string[];
  /** It has an effect whose text couldn't be worked out. */
  unread?: boolean;
  /** The quote under an item's name in the game. */
  flavor?: string;
  set?: { name: string; bonuses: { pieces: number; text: string }[] };
}

export interface GearSuffix {
  /** Bonus list id, as auctions and worn items carry it. */
  id: number;
  /** "of the Bear". */
  name: string;
  /** Share of the item's budget per stat, in 1/10,000. */
  shares: Stats;
}

export interface GearTables {
  items: Map<number, GearItem>;
  suffixes: Map<number, GearSuffix>;
}

/** Which budget column a slot uses. */
const BUDGET_COLUMN: Record<number, number> = { 1: 0, 5: 0, 7: 0, 15: 0, 17: 0, 20: 0, 3: 1, 6: 1, 8: 1, 10: 1, 12: 1, 2: 2, 9: 2, 11: 2, 14: 2, 16: 2, 23: 2, 13: 3, 21: 3, 22: 3, 25: 4, 26: 4, 28: 4 };
/** Worn for looks only. */
const SHIRT = 4;
const TABARD = 19;
/** A weapon for casters hits for less than its level says: this bit of Flags_4 marks it. */
const CASTER_WEAPON = 0x100;
const CASTER_SHARE = { oneHand: 0.66, twoHand: 0.74 };
const WAND = 19;
const TWO_HAND = 17;
const RANGED = new Set([15, 25, 26]);
const ARMOR_TABLE = ["", "Cloth", "Leather", "Mail", "Plate"];
const ARMOR_SHARE = ["", "Clothmodifier", "Leathermodifier", "Chainmodifier", "Platemodifier"];
const SHIELD = 6;

type Row = Record<string, string>;
function* eachRow(csv: string, need: string[]): Generator<Row> {
  let head: string[] | null = null;
  for (const r of csvRecords(csv)) {
    if (!head) {
      head = r;
      const missing = need.filter((c) => !head!.includes(c));
      if (missing.length) throw new Error(`A game table has no ${missing.join(", ")} column`);
      continue;
    }
    const row: Row = {};
    for (let i = 0; i < head.length; i++) row[head[i]!] = r[i] ?? "";
    yield row;
  }
}
const rows = (csv: string, need: string[]) => [...eachRow(csv, need)];
const byLevel = (list: Row[]) => new Map(list.map((r) => [Number(r.ItemLevel ?? r.ID), r]));

export interface GearCsv {
  itemSparse: string;
  classicItemSparse: string;
  item: string;
  randPropPoints: string;
  itemBonus: string;
  itemNameDescription: string;
  armorTotal: string;
  armorQuality: string;
  armorShield: string;
  armorLocation: string;
  damageOneHand: string;
  damageTwoHand: string;
  damageRanged: string;
  damageWand: string;
  itemSet: string;
}

/** A suffix's stats on an item with this budget. */
export function suffixStats(suffix: GearSuffix, budget: number): Stats {
  const out: Stats = {};
  for (const [k, share] of Object.entries(suffix.shares)) {
    const v = Math.round((share * budget) / 10_000);
    if (v) out[k] = v;
  }
  return out;
}

/** `pause` runs every so often, so a busy bot can answer in between. */
export async function buildGear(csv: GearCsv, pause: () => Promise<void> = async () => {}, spells?: SpellTexts): Promise<GearTables> {
  const kinds = new Map(rows(csv.item, ["ID", "ClassID", "SubclassID"]).map((r) => [Number(r.ID), { itemClass: Number(r.ClassID), subclass: Number(r.SubclassID) }]));
  const budgets = new Map(rows(csv.randPropPoints, ["ID", "Epic_0", "Superior_0", "Good_0"]).map((r) => [Number(r.ID), r]));
  const total = byLevel(rows(csv.armorTotal, ["ItemLevel", "Cloth", "Plate"]));
  const quality = byLevel(rows(csv.armorQuality, ["ID", "Qualitymod_2"]));
  const shield = byLevel(rows(csv.armorShield, ["ItemLevel", "Quality_2"]));
  const location = new Map(rows(csv.armorLocation, ["ID", "Clothmodifier", "Platemodifier"]).map((r) => [Number(r.ID), r]));
  const damage = { one: byLevel(rows(csv.damageOneHand, ["ItemLevel", "Quality_2"])), two: byLevel(rows(csv.damageTwoHand, ["ItemLevel", "Quality_2"])), ranged: byLevel(rows(csv.damageRanged, ["ItemLevel", "Quality_2"])), wand: byLevel(rows(csv.damageWand, ["ItemLevel", "Quality_2"])) };
  const sets = new Map(rows(csv.itemSet, ["ID", "Name_lang"]).map((r) => [Number(r.ID), { name: r.Name_lang ?? "", bonuses: spells?.forSet(Number(r.ID)) ?? [] }]));

  const items = new Map<number, GearItem>();
  const add = async (csvText: string, known: boolean) => {
    let n = 0;
    for (const r of eachRow(csvText, ["ID", "Display_lang", "InventoryType", "ItemLevel", "RequiredLevel", "OverallQualityID", "AllowableClass", "StatPercentEditor_0", "StatModifier_bonusStat_0", "RequiredSkill", "MinFactionID", "RequiredPVPRank", "Description_lang", "ItemSet", "ItemDelay", "DmgVariance", "Flags_4"])) {
      if (++n % 1000 === 0) await pause();
      const id = Number(r.ID);
      const slot = Number(r.InventoryType);
      const kind = kinds.get(id);
      const name = r.Display_lang ?? "";
      if (!kind || (kind.itemClass !== 2 && kind.itemClass !== 4) || (!(slot in BUDGET_COLUMN) && slot !== SHIRT && slot !== TABARD) || !name || items.has(id)) continue;
      const showOnly = Boolean(Number(r.RequiredSkill) || Number(r.MinFactionID) || Number(r.RequiredPVPRank)) || slot === SHIRT || slot === TABARD;
      const itemLevel = Number(r.ItemLevel);
      const q = Number(r.OverallQualityID);
      const row = budgets.get(itemLevel);
      const budget = Number(row?.[`${q >= 4 ? "Epic" : q === 3 ? "Superior" : "Good"}_${BUDGET_COLUMN[slot]}`] ?? 0);
      const stats: Stats = {};
      if (known)
        for (let i = 0; i < 10; i++) {
          const stat = STAT_BY_ID[Number(r[`StatModifier_bonusStat_${i}`])];
          const v = Math.round((Number(r[`StatPercentEditor_${i}`]) * budget) / 10_000);
          if (stat && v) stats[stat] = (stats[stat] ?? 0) + v;
        }
      let armor = 0;
      if (kind.itemClass === 4) {
        if (kind.subclass === SHIELD) armor = Number(shield.get(itemLevel)?.[`Quality_${q}`] ?? 0);
        else if (ARMOR_TABLE[kind.subclass]) armor = Number(total.get(itemLevel)?.[ARMOR_TABLE[kind.subclass]!] ?? 0) * Number(location.get(slot === 20 ? 5 : slot)?.[ARMOR_SHARE[kind.subclass]!] ?? 0) * Number(quality.get(itemLevel)?.[`Qualitymod_${q}`] ?? 0);
      }
      const weapon = kind.itemClass === 2;
      const caster = Number(r.Flags_4) & CASTER_WEAPON ? (slot === TWO_HAND ? CASTER_SHARE.twoHand : CASTER_SHARE.oneHand) : 1;
      const dps = weapon ? Number((kind.subclass === WAND ? damage.wand : RANGED.has(slot) ? damage.ranged : slot === TWO_HAND ? damage.two : damage.one).get(itemLevel)?.[`Quality_${q}`] ?? 0) * caster : 0;
      const own = spells?.forItem(id);
      const set = sets.get(Number(r.ItemSet));
      const more: Partial<GearItem> = {
        ...(showOnly ? { showOnly } : {}),
        ...(weapon && Number(r.ItemDelay) ? { speed: Number(r.ItemDelay) / 1000, spread: Number(r.DmgVariance) } : {}),
        ...(own?.effects.length ? { effects: own.effects } : {}),
        ...(own?.unread ? { unread: true } : {}),
        ...(r.Description_lang ? { flavor: r.Description_lang } : {}),
        ...(set?.name ? { set } : {}),
      };
      items.set(id, { id, name, ...kind, slot, quality: q, itemLevel, requiredLevel: Number(r.RequiredLevel), classMask: Number(r.AllowableClass), armor: Math.round(armor), dps: Math.round(dps * 10) / 10, stats, budget, known, ...more });
    }
  };
  await pause();
  await add(csv.itemSparse, true);
  await add(csv.classicItemSparse, false);
  if (!items.size) throw new Error("Wago Tools returned no wearable items");

  const words = new Map(rows(csv.itemNameDescription, ["ID", "Description_lang"]).map((r) => [Number(r.ID), r.Description_lang ?? ""]));
  const suffixes = new Map<number, GearSuffix>();
  for (const r of rows(csv.itemBonus, ["Value_0", "Value_1", "ParentItemBonusListID", "Type"])) {
    const type = Number(r.Type);
    if (type !== 2 && type !== 5) continue;
    const id = Number(r.ParentItemBonusListID);
    let s = suffixes.get(id);
    if (!s) suffixes.set(id, (s = { id, name: "", shares: {} }));
    if (type === 5) s.name = words.get(Number(r.Value_0)) ?? "";
    else {
      const stat = STAT_BY_ID[Number(r.Value_0)];
      if (stat) s.shares[stat] = (s.shares[stat] ?? 0) + Number(r.Value_1);
    }
  }
  for (const [id, s] of suffixes) if (!Object.keys(s.shares).length) suffixes.delete(id);
  return { items, suffixes };
}

const nextTick = () => new Promise<void>((r) => setImmediate(r));

export interface GearSource {
  load(): Promise<GearTables>;
}

export class WagoGear implements GearSource {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  async load(): Promise<GearTables> {
    const urls: Record<keyof GearCsv, string> = {
      itemSparse: WAGO("ItemSparse"),
      classicItemSparse: WAGO("ItemSparse", "wow_classic_era"),
      item: WAGO("Item"),
      randPropPoints: WAGO("RandPropPoints"),
      itemBonus: WAGO("ItemBonus"),
      itemNameDescription: WAGO("ItemNameDescription"),
      armorTotal: WAGO("ItemArmorTotal"),
      armorQuality: WAGO("ItemArmorQuality"),
      armorShield: WAGO("ItemArmorShield"),
      armorLocation: WAGO("ArmorLocation"),
      damageOneHand: WAGO("ItemDamageOneHand"),
      damageTwoHand: WAGO("ItemDamageTwoHand"),
      damageRanged: WAGO("ItemDamageRanged"),
      damageWand: WAGO("ItemDamageWand"),
      itemSet: WAGO("ItemSet"),
    };
    const spellUrls: Record<keyof EffectCsv, string> = {
      itemEffect: WAGO("ItemEffect"),
      itemXItemEffect: WAGO("ItemXItemEffect"),
      spell: WAGO("Spell"),
      spellEffect: WAGO("SpellEffect"),
      spellMisc: WAGO("SpellMisc"),
      spellDuration: WAGO("SpellDuration"),
      spellRadius: WAGO("SpellRadius"),
      spellRange: WAGO("SpellRange"),
      spellAuraOptions: WAGO("SpellAuraOptions"),
      spellCooldowns: WAGO("SpellCooldowns"),
      itemSetSpell: WAGO("ItemSetSpell"),
    };
    const spells = await SpellTexts.load(await this.tables(spellUrls), nextTick);
    return buildGear(await this.tables(urls), nextTick, spells);
  }

  private async tables<K extends string>(urls: Record<K, string>): Promise<Record<K, string>> {
    const keys = Object.keys(urls) as K[];
    const texts = await inParallel(keys, 3, async (k) => {
      const res = await this.fetchImpl(urls[k], { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`Wago Tools returned ${res.status}`);
      return res.text();
    });
    return Object.fromEntries(keys.map((k, i) => [k, texts[i]!])) as Record<K, string>;
  }
}
