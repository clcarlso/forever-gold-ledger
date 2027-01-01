import type { Stats } from "./gear-data";

/**
 * A rough worth for gear, so two items can be compared for one character. The
 * weights are in "attack power" (or "spell power") points and come from common
 * Classic rules of thumb (1 strength = 2 attack power, 14 attack power = 1
 * damage per second). They rank items; they are not a simulation.
 */
export interface Role {
  /** "Protection Warrior". */
  label: string;
  /** What the weights favor, in plain words. */
  favors: string;
  weights: Stats;
  /** Worth of one point of weapon damage per second, by where it is worn. */
  dps: { main: number; off: number; ranged: number };
  /** Worth of one point of armor. */
  armor: number;
  /** Uses a shield: two-handers are not suggested. */
  shield?: boolean;
}

const STR: Stats = { strength: 2, agility: 1.4, attackPower: 1, crit: 1.8, hit: 2.4, expertise: 2, haste: 1.2, stamina: 0.7 };
const AGI: Stats = { agility: 2.2, strength: 1, attackPower: 1, crit: 1.8, hit: 2.4, expertise: 2, haste: 1.2, stamina: 0.6 };
const TANK: Stats = { stamina: 2, strength: 1.2, agility: 1.3, defense: 2, dodge: 1.8, parry: 1.6, block: 1, blockValue: 0.8, bonusArmor: 0.1, attackPower: 0.4, hit: 1.2, expertise: 1.4, crit: 0.7, healthRegen: 0.5 };
const CASTER: Stats = { spellPower: 1, spellDamage: 1, intellect: 0.5, crit: 0.8, hit: 1.2, haste: 0.9, spirit: 0.3, stamina: 0.5, manaRegen: 1.2 };
const HEALER: Stats = { spellPower: 1, healing: 1, intellect: 0.8, spirit: 0.5, manaRegen: 2.4, crit: 0.6, haste: 0.7, stamina: 0.5 };
const MELEE = { main: 12, off: 6, ranged: 0.5 };
const NO_WEAPON = { main: 0, off: 0, ranged: 0.5 };

type Spec = Omit<Role, "label">;
const strength: Spec = { favors: "strength, hit and crit", weights: STR, dps: MELEE, armor: 0.02 };
const agility: Spec = { favors: "agility, hit and crit", weights: AGI, dps: MELEE, armor: 0.02 };
const tank: Spec = { favors: "stamina, armor and avoidance", weights: TANK, dps: { main: 5, off: 2, ranged: 0.3 }, armor: 0.1, shield: true };
const caster = (school: string[], extra: Stats = {}): Spec => ({ favors: "spell power, hit and intellect", weights: { ...CASTER, ...Object.fromEntries(school.map((s) => [`${s}Damage`, 0.9])), ...extra }, dps: NO_WEAPON, armor: 0.01 });
const healer = (extra: Stats = {}): Spec => ({ favors: "healing, intellect and mana", weights: { ...HEALER, ...extra }, dps: NO_WEAPON, armor: 0.01 });

/** By class, then talent tree. The first entry is used before any points are spent. */
const SPECS: Record<string, Record<string, Spec>> = {
  warrior: { Arms: strength, Fury: strength, Protection: tank },
  paladin: {
    Retribution: { ...strength, weights: { ...STR, spellPower: 0.3, spellDamage: 0.3, intellect: 0.2 } },
    Holy: healer(),
    Protection: { ...tank, weights: { ...TANK, spellPower: 0.5, spellDamage: 0.5, intellect: 0.3 } },
  },
  hunter: Object.fromEntries(["Marksmanship", "Beast Mastery", "Survival"].map((t) => [t, { favors: "agility, hit and crit", weights: { ...AGI, strength: 0.1, rangedAttackPower: 1, intellect: 0.4, spirit: 0.2, manaRegen: 1 }, dps: { main: 0.5, off: 0.3, ranged: 12 }, armor: 0.02 } satisfies Spec])),
  rogue: { Combat: agility, Assassination: agility, Subtlety: agility },
  priest: { Shadow: caster(["shadow"], { spirit: 0.5 }), Holy: healer({ spirit: 0.8 }), Discipline: healer() },
  shaman: { Enhancement: { ...strength, weights: { ...STR, agility: 1.6, intellect: 0.3 } }, Elemental: caster(["nature", "fire"]), Restoration: healer() },
  mage: { Frost: caster(["frost"]), Fire: caster(["fire"]), Arcane: caster(["arcane"], { intellect: 0.7 }) },
  warlock: { Affliction: caster(["shadow"], { stamina: 0.7 }), Demonology: caster(["shadow", "fire"], { stamina: 0.8 }), Destruction: caster(["fire", "shadow"]) },
  // In cat and bear form the weapon's own damage does not count.
  druid: { "Feral Combat": { favors: "agility, strength and stamina", weights: { ...AGI, strength: 2, stamina: 1, defense: 0.8, dodge: 1 }, dps: NO_WEAPON, armor: 0.05 }, Feral: { favors: "agility, strength and stamina", weights: { ...AGI, strength: 2, stamina: 1, defense: 0.8, dodge: 1 }, dps: NO_WEAPON, armor: 0.05 }, Balance: caster(["nature", "arcane"]), Restoration: healer({ spirit: 0.8 }) },
};

const title = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** How to weigh gear for a class and its main talent tree; null for an unknown class. */
export function roleFor(className: string, mainTree: string | null): Role | null {
  const specs = SPECS[className];
  if (!specs) return null;
  const spec = (mainTree && specs[mainTree]) || Object.values(specs)[0]!;
  const name = mainTree && specs[mainTree] ? `${mainTree} ` : "";
  return { label: `${name}${title(className)}`, ...spec };
}

export type WeaponHand = "main" | "off" | "ranged";

export function gearScore(role: Role, item: { stats: Stats; armor: number; dps: number }, hand: WeaponHand | null = null): number {
  let n = item.armor * role.armor + (hand ? item.dps * role.dps[hand] : 0);
  for (const [k, v] of Object.entries(item.stats)) n += v * (role.weights[k] ?? 0);
  return n;
}

// Weapon subclasses: 0 axe, 1 two-handed axe, 2 bow, 3 gun, 4 mace, 5 two-handed mace, 6 polearm, 7 sword,
// 8 two-handed sword, 10 staff, 13 fist, 15 dagger, 16 thrown, 18 crossbow, 19 wand.
const WEAPONS: Record<string, number[]> = {
  warrior: [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 13, 15, 16, 18],
  paladin: [0, 1, 4, 5, 6, 7, 8],
  hunter: [0, 1, 2, 3, 6, 7, 8, 10, 13, 15, 18],
  rogue: [2, 3, 4, 7, 13, 15, 16, 18],
  priest: [4, 10, 15, 19],
  shaman: [0, 1, 4, 5, 10, 13, 15],
  mage: [7, 10, 15, 19],
  warlock: [7, 10, 15, 19],
  druid: [4, 5, 10, 13, 15],
};
const CLASS_BIT: Record<string, number> = { warrior: 1, paladin: 2, hunter: 4, rogue: 8, priest: 16, shaman: 64, mage: 128, warlock: 256, druid: 1024 };
const SHIELD = 6;

/** Weapon and armor subclasses a class can wear at a level (mail and plate come at 40). */
export function usableGear(className: string, level: number): { weapons: number[]; armor: number[] } {
  const late = level >= 40 ? 1 : 0;
  const heaviest: Record<string, number> = { warrior: 3 + late, paladin: 3 + late, hunter: 2 + late, shaman: 2 + late, rogue: 2, druid: 2 };
  const top = heaviest[className] ?? 1;
  const armor = [0, ...Array.from({ length: top }, (_, i) => i + 1)];
  if (["warrior", "paladin", "shaman"].includes(className)) armor.push(SHIELD);
  return { weapons: WEAPONS[className] ?? [], armor };
}

/** True when an item's class list (a bit per class) allows this class. */
export function classAllowed(mask: number, className: string): boolean {
  const bit = CLASS_BIT[className];
  return mask <= 0 || bit === undefined || (mask & bit) !== 0;
}
