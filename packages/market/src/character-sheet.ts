import type { Stats } from "./gear-data";

/** Everything /character shows, from Blizzard's public character pages. */
export interface WornItem {
  id: number;
  name: string;
  /** Blizzard's slot name: HEAD, FINGER_1, MAIN_HAND… */
  slot: string;
  /** "TWOHWEAPON", "SHIELD", "WEAPON"… */
  kind: string;
  itemClass: number;
  subclass: number;
  /** 0 poor … 4 epic, 5 legendary. */
  quality: number;
  stats: Stats;
  /** Bonuses that aren't a plain stat, as Blizzard words them: "Equip: +18 Attack Power vs Beasts". */
  otherStats?: string[];
  armor: number;
  dps: number;
  /** Weapons: lowest and highest damage, and seconds per swing. */
  damage?: [number, number];
  speed?: number;
  itemLevel?: number;
  requiredLevel?: number;
  enchants: string[];
  /** "Equip:", "Use:" and "Chance on hit:" texts. */
  effects: string[];
  /** Set name with pieces worn, e.g. "Battlegear of Valor (4/8)". */
  set: string | null;
  /** Every bonus of its set; `on` when enough pieces are worn. */
  setBonuses?: { pieces: number; text: string; on: boolean }[];
}

export interface TalentTree {
  name: string;
  points: number;
  /** `text` is what it does at this rank. */
  talents: { id: number | null; name: string; rank: number; text: string | null }[];
}

export interface CharacterSheet {
  slug: string;
  name: string;
  level: number;
  className: string;
  race: string | null;
  faction: "horde" | "alliance" | null;
  guild: string | null;
  lastLogin: Date | null;
  gear: WornItem[];
  /** Short list of the numbers on the character pane. */
  stats: {
    health: number | null;
    power: { name: string; value: number } | null;
    armor: number | null;
    strength: number | null;
    agility: number | null;
    stamina: number | null;
    intellect: number | null;
    spirit: number | null;
    attackPower: number | null;
    spellPower: number | null;
    healing: number | null;
    meleeCrit: number | null;
    spellCrit: number | null;
    dodge: number | null;
    parry: number | null;
    block: number | null;
    defense: number | null;
  };
  /** The talents in use, most points first. */
  talents: TalentTree[];
  /** The talent set not in use, for characters with two. */
  otherTalents: TalentTree[];
  professions: { name: string; points: number; max: number; primary: boolean }[];
  reputations: { name: string; standing: string; tier: number; value: number; max: number }[];
  /** Quests finished and in the log. */
  questsDone: Set<number>;
  questsActive: Set<number>;
  /** Full-body picture with a clear background. */
  picture: string | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const QUALITY = ["POOR", "COMMON", "UNCOMMON", "RARE", "EPIC", "LEGENDARY", "ARTIFACT"];
/** Blizzard's stat names to the ones in gear-data.ts. */
const STAT: Record<string, string> = {
  AGILITY: "agility", STRENGTH: "strength", INTELLECT: "intellect", SPIRIT: "spirit", STAMINA: "stamina",
  DEFENSE_SKILL_RATING: "defense", DODGE_RATING: "dodge", PARRY_RATING: "parry", BLOCK_RATING: "block", BLOCK_VALUE: "blockValue",
  HIT_RATING: "hit", CRIT_RATING: "crit", HASTE_RATING: "haste", EXPERTISE_RATING: "expertise",
  ATTACK_POWER: "attackPower", RANGED_ATTACK_POWER: "rangedAttackPower",
  SPELL_POWER: "spellPower", SPELL_HEALING_DONE: "healing", SPELL_DAMAGE_DONE: "spellDamage", SPELL_PENETRATION: "spellPenetration", MANA_REGENERATION: "manaRegen", HEALTH_REGEN: "healthRegen",
  EXTRA_ARMOR: "bonusArmor",
  FIRE_RESISTANCE: "fireResistance", FROST_RESISTANCE: "frostResistance", HOLY_RESISTANCE: "holyResistance", SHADOW_RESISTANCE: "shadowResistance", NATURE_RESISTANCE: "natureResistance", ARCANE_RESISTANCE: "arcaneResistance",
  BONUS_STAT_HOLY_DAMAGE_DONE: "holyDamage", BONUS_STAT_FIRE_DAMAGE_DONE: "fireDamage", BONUS_STAT_NATURE_DAMAGE_DONE: "natureDamage", BONUS_STAT_FROST_DAMAGE_DONE: "frostDamage", BONUS_STAT_SHADOW_DAMAGE_DONE: "shadowDamage", BONUS_STAT_ARCANE_DAMAGE_DONE: "arcaneDamage",
};

function weaponNumbers(w: Obj): Pick<WornItem, "damage" | "speed"> {
  const low = num(obj(w.damage).min_value);
  const high = num(obj(w.damage).max_value);
  const ms = num(obj(w.attack_speed).value);
  return { ...(low !== null && high !== null ? { damage: [low, high] } : {}), ...(ms ? { speed: ms / 1000 } : {}) };
}

/** "(5) Set: Taking damage…" or "Set: +100 Armor." */
const setBonuses = (set: Obj) =>
  arr(set.effects).flatMap((x) => {
    const words = str(x.display_string)?.replace(/^(\(\d+\) )?Set: /, "");
    return words ? [{ pieces: num(x.required_count) ?? 0, text: words, on: x.is_active === true }] : [];
  });

/** The talents of one set, most points first. */
const talentTrees = (group: Obj | undefined): TalentTree[] =>
  arr(group?.specializations)
    .map((t): TalentTree => ({
      name: str(t.specialization_name) ?? str(obj(t.specialization).name) ?? "Talents",
      points: num(t.spent_points) ?? 0,
      talents: arr(t.talents).flatMap((x) => {
        const name = str(obj(x.talent).name) ?? str(obj(obj(x.spell_tooltip).spell).name);
        return name ? [{ id: num(obj(x.talent).id), name, rank: num(x.talent_rank) ?? 1, text: str(obj(x.spell_tooltip).description) }] : [];
      }),
    }))
    .sort((a, b) => b.points - a.points);

/** Name, stats and effects of one item, as worn gear and Blizzard's item preview both write them. */
export function parseItemDetail(v: unknown): Omit<WornItem, "slot" | "set" | "setBonuses"> | null {
  const e = obj(v);
  const id = num(obj(e.item).id);
  const name = str(e.name);
  if (id === null || !name) return null;
  const stats: Stats = {};
  const otherStats: string[] = [];
  for (const s of arr(e.stats)) {
    const key = STAT[str(obj(s.type).type) ?? ""];
    const value = num(s.value);
    const words = str(obj(s.display).display_string);
    if (key && value) stats[key] = (stats[key] ?? 0) + value;
    else if (words) otherStats.push(words);
  }
  const level = num(obj(e.level).value);
  const needs = num(obj(obj(e.requirements).level).value);
  return {
    id,
    name,
    kind: str(obj(e.inventory_type).type) ?? "",
    itemClass: num(obj(e.item_class).id) ?? 4,
    subclass: num(obj(e.item_subclass).id) ?? 0,
    quality: Math.max(0, QUALITY.indexOf(str(obj(e.quality).type) ?? "COMMON")),
    stats,
    ...(otherStats.length ? { otherStats } : {}),
    armor: num(obj(e.armor).value) ?? 0,
    dps: num(obj(obj(e.weapon).dps).value) ?? 0,
    ...weaponNumbers(obj(e.weapon)),
    ...(level ? { itemLevel: level } : {}),
    ...(needs ? { requiredLevel: needs } : {}),
    enchants: arr(e.enchantments).flatMap((x) => str(x.display_string)?.replace(/^Enchanted: /, "") ?? []),
    effects: arr(e.spells).flatMap((x) => str(x.description) ?? []),
  };
}

export interface SheetPages {
  summary: unknown;
  equipment: unknown;
  statistics: unknown;
  specializations: unknown;
  professions: unknown;
  reputations: unknown;
  quests: unknown;
  completed: unknown;
  media: unknown;
}

/** Join the character pages. A page that is missing leaves its part empty. */
export function parseSheet(slug: string, p: SheetPages): CharacterSheet {
  const s = obj(p.summary);
  const st = obj(p.statistics);
  const effective = (k: string) => num(obj(st[k]).effective);
  const percent = (k: string) => num(obj(st[k]).value);
  const faction = str(obj(s.faction).type)?.toLowerCase();
  const gear: WornItem[] = [];
  for (const e of arr(obj(p.equipment).equipped_items)) {
    const item = parseItemDetail(e);
    const slot = str(obj(e.slot).type);
    const bonuses = setBonuses(obj(e.set));
    if (item && slot) gear.push({ ...item, slot, set: str(obj(e.set).display_string), ...(bonuses.length ? { setBonuses: bonuses } : {}) });
  }
  const groups = arr(obj(p.specializations).specialization_groups);
  const active = groups.find((g) => g.is_active === true) ?? groups[0];
  const skills = (v: unknown, primary: boolean) =>
    arr(v).flatMap((e) => {
      const name = str(obj(e.profession).name);
      const tiers = arr(e.tiers).sort((a, b) => (num(b.skill_points) ?? 0) - (num(a.skill_points) ?? 0));
      const top = tiers[0] ?? e;
      return name ? [{ name, points: num(top.skill_points) ?? 0, max: num(top.max_skill_points) ?? 300, primary }] : [];
    });
  const ids = (v: unknown) => new Set(arr(v).flatMap((q) => num(q.id) ?? []));
  const name = str(s.name) ?? slug;
  const surname = str(s.surname);
  const login = num(s.last_login_timestamp);
  const power = num(st.power);
  const powerName = str(obj(st.power_type).name);
  return {
    slug,
    name: surname ? `${name} ${surname}` : name,
    level: num(s.level) ?? 1,
    className: (str(obj(s.character_class).name) ?? "unknown").toLowerCase(),
    race: str(obj(s.race).name),
    faction: faction === "horde" || faction === "alliance" ? faction : null,
    guild: str(obj(s.guild).name),
    lastLogin: login ? new Date(login) : null,
    gear,
    stats: {
      health: num(st.health),
      power: power !== null && powerName ? { name: powerName, value: power } : null,
      armor: effective("armor"),
      strength: effective("strength"),
      agility: effective("agility"),
      stamina: effective("stamina"),
      intellect: effective("intellect"),
      spirit: effective("spirit"),
      attackPower: num(st.attack_power),
      spellPower: num(st.spell_power),
      healing: num(st.spell_healing),
      meleeCrit: percent("melee_crit"),
      spellCrit: percent("spell_crit"),
      dodge: percent("dodge"),
      parry: percent("parry"),
      block: percent("block"),
      defense: effective("defense"),
    },
    talents: talentTrees(active),
    otherTalents: talentTrees(groups.find((g) => g !== active)),
    professions: [...skills(obj(p.professions).primaries, true), ...skills(obj(p.professions).secondaries, false)],
    reputations: arr(obj(p.reputations).reputations)
      .flatMap((r) => {
        const faction = str(obj(r.faction).name);
        const x = obj(r.standing);
        return faction ? [{ name: faction, standing: str(x.name) ?? "", tier: num(x.tier) ?? 0, value: num(x.value) ?? 0, max: num(x.max) ?? 0 }] : [];
      })
      .sort((a, b) => b.tier - a.tier || b.value - a.value),
    questsDone: ids(obj(p.completed).quests),
    questsActive: ids(obj(p.quests).in_progress),
    picture: arr(obj(p.media).assets).map((a) => str(a.value)).find((v) => v?.endsWith("-main-raw.png")) ?? null,
  };
}

/** Reads one item's tooltip; null when Blizzard has no page for it. */
export interface ItemDetailSource {
  detail(itemId: number): Promise<Omit<WornItem, "slot" | "set" | "setBonuses"> | null>;
}

/** Item tooltips from Blizzard's item pages, kept in memory. */
export class BlizzardItemDetails implements ItemDetailSource {
  private readonly cache = new Map<number, Promise<Omit<WornItem, "slot" | "set" | "setBonuses"> | null>>();

  constructor(private readonly client: { get(path: string): Promise<unknown> }) {}

  detail(itemId: number): Promise<Omit<WornItem, "slot" | "set" | "setBonuses"> | null> {
    const hit = this.cache.get(itemId);
    if (hit) return hit;
    const p = this.client.get(`/data/wow/item/${itemId}`).then((body) => (body ? parseItemDetail(obj(body).preview_item) : null));
    if (this.cache.size >= 2_000) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(itemId, p);
    p.catch(() => this.cache.delete(itemId));
    return p;
  }
}
