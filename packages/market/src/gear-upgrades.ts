import type { CharacterSheet, WornItem } from "./character-sheet";
import type { GearItem, Stats } from "./gear-data";
import type { GearListing } from "./game-data";
import { classAllowed, gearScore, type Role, type WeaponHand } from "./gear-score";
import type { QuestData } from "./quest-data";

/** A piece of gear that beats what the character wears. */
export interface Upgrade {
  from: "auction" | "quest";
  itemId: number;
  name: string;
  quality: number;
  /** "Hands", "Ring", "Two-hand"…: one upgrade is picked per slot. */
  slot: string;
  /** What it would replace; empty for an empty slot. */
  replaces: WornItem[];
  score: number;
  gain: number;
  /** Gain compared with what is worn, in percent; null for an empty slot. */
  gainPercent: number | null;
  /** Every stat that goes up or down. */
  changes: { stat: string; by: number }[];
  effects: string[];
  price: number | null;
  quest: QuestData | null;
  choice: boolean | null;
  /** Blizzard's item page can confirm it (Forever items without a random suffix). */
  checkable: boolean;
}

export interface Candidate {
  from: "auction" | "quest";
  item: GearItem;
  name: string;
  stats: Stats;
  armor: number;
  dps: number;
  effects: string[];
  price: number | null;
  quest: QuestData | null;
  choice: boolean | null;
  checkable: boolean;
}

interface Place {
  label: string;
  /** Slots it can go in; with two (rings), the weaker item is replaced. */
  slots: string[];
  hand: WeaponHand | null;
  /** A two-hander replaces both hands. */
  both?: boolean;
}

const PLACES: Record<number, Place> = {
  1: { label: "Head", slots: ["HEAD"], hand: null },
  2: { label: "Neck", slots: ["NECK"], hand: null },
  3: { label: "Shoulders", slots: ["SHOULDER"], hand: null },
  5: { label: "Chest", slots: ["CHEST"], hand: null },
  20: { label: "Chest", slots: ["CHEST"], hand: null },
  6: { label: "Waist", slots: ["WAIST"], hand: null },
  7: { label: "Legs", slots: ["LEGS"], hand: null },
  8: { label: "Feet", slots: ["FEET"], hand: null },
  9: { label: "Wrist", slots: ["WRIST"], hand: null },
  10: { label: "Hands", slots: ["HANDS"], hand: null },
  11: { label: "Ring", slots: ["FINGER_1", "FINGER_2"], hand: null },
  12: { label: "Trinket", slots: ["TRINKET_1", "TRINKET_2"], hand: null },
  16: { label: "Back", slots: ["BACK"], hand: null },
  13: { label: "Main hand", slots: ["MAIN_HAND"], hand: "main" },
  21: { label: "Main hand", slots: ["MAIN_HAND"], hand: "main" },
  22: { label: "Off hand", slots: ["OFF_HAND"], hand: "off" },
  14: { label: "Off hand", slots: ["OFF_HAND"], hand: null },
  23: { label: "Off hand", slots: ["OFF_HAND"], hand: null },
  17: { label: "Two-hand", slots: ["MAIN_HAND", "OFF_HAND"], hand: "main", both: true },
  15: { label: "Ranged", slots: ["RANGED"], hand: "ranged" },
  25: { label: "Ranged", slots: ["RANGED"], hand: "ranged" },
  26: { label: "Ranged", slots: ["RANGED"], hand: "ranged" },
};

const handOf = (slot: string): WeaponHand | null => (slot === "MAIN_HAND" ? "main" : slot === "OFF_HAND" ? "off" : slot === "RANGED" ? "ranged" : null);

export function auctionCandidate(l: GearListing): Candidate {
  const suffixed = l.name !== l.item.name;
  return { from: "auction", item: l.item, name: l.name, stats: l.stats, armor: l.item.armor, dps: l.item.dps, effects: l.item.effects ?? [], price: l.price, quest: null, choice: null, checkable: l.item.known && !suffixed };
}

export function questCandidate(item: GearItem, quest: QuestData, choice: boolean | null): Candidate {
  return { from: "quest", item, name: item.name, stats: item.stats, armor: item.armor, dps: item.dps, effects: item.effects ?? [], price: null, quest, choice, checkable: item.known };
}

function changesOf(c: Candidate, replaces: WornItem[], role: Role, hand: WeaponHand | null): { stat: string; by: number }[] {
  const by: Stats = { ...c.stats };
  if (c.armor) by.armor = c.armor;
  if (hand && role.dps[hand] >= 1 && c.dps) by.dps = c.dps;
  for (const w of replaces) {
    for (const [k, v] of Object.entries(w.stats)) by[k] = (by[k] ?? 0) - v;
    if (w.armor) by.armor = (by.armor ?? 0) - w.armor;
    const h = handOf(w.slot);
    if (h && role.dps[h] >= 1 && w.dps) by.dps = (by.dps ?? 0) - w.dps;
  }
  const weight = (k: string) => (k === "armor" ? role.armor : k === "dps" ? role.dps[hand ?? "main"] : (role.weights[k] ?? 0.05));
  return Object.entries(by)
    .map(([stat, v]) => ({ stat, by: stat === "dps" ? Math.round(v * 10) / 10 : Math.round(v) }))
    .filter((x) => x.by)
    .sort((a, b) => Math.abs(b.by * weight(b.stat)) - Math.abs(a.by * weight(a.stat)));
}

/** Smallest gain worth showing, in score points and as a share of what is worn. */
const MIN_GAIN = 2;
const MIN_SHARE = 0.05;

/** Compare one item with what is worn in its slot. Null when it isn't better or doesn't fit. */
export function compareGear(sheet: CharacterSheet, role: Role, c: Candidate): Upgrade | null {
  const place = PLACES[c.item.slot];
  if (!place || c.item.requiredLevel > sheet.level || !classAllowed(c.item.classMask, sheet.className)) return null;
  const worn = (slot: string) => sheet.gear.find((w) => w.slot === slot);
  // Already wearing it.
  if (sheet.gear.some((w) => w.id === c.item.id && w.name === c.name)) return null;
  const main = worn("MAIN_HAND");
  const twoHander = main?.kind === "TWOHWEAPON";
  let replaces: WornItem[];
  let label = place.label;
  let hand = place.hand;
  if (place.both) {
    if (role.shield && !twoHander) return null;
    replaces = place.slots.flatMap((s) => worn(s) ?? []);
  } else if (handOf(place.slots[0]!) === "main" || place.slots[0] === "OFF_HAND") {
    // One-handed gear next to a two-hander needs a second item to be fair: not compared.
    if (twoHander) return null;
    const off = worn("OFF_HAND");
    replaces = place.slots.flatMap((s) => worn(s) ?? []);
    // A shield is not swapped for a second weapon, or the other way around.
    if (place.slots[0] === "OFF_HAND" && off && (off.itemClass === 2) !== (c.item.itemClass === 2)) return null;
    if (place.slots[0] === "OFF_HAND" && role.shield && c.item.slot !== 14) return null;
    if (place.slots[0] === "OFF_HAND" && !off && c.item.itemClass === 2) return null;
    if (place.slots[0] === "OFF_HAND" && off?.kind === "SHIELD" && c.item.slot !== 14) return null;
    // A one-hander can also go in the off hand of someone who fights with two weapons.
    if (c.item.slot === 13 && off?.itemClass === 2 && main && gearScore(role, off, "off") < gearScore(role, main, "main") * 0.5) {
      const inOff = gearScore(role, c, "off") - gearScore(role, off, "off");
      const inMain = gearScore(role, c, "main") - gearScore(role, main, "main");
      if (inOff > inMain) {
        replaces = [off];
        label = "Off hand";
        hand = "off";
      }
    }
  } else if (place.slots.length > 1) {
    const pair = place.slots.map(worn);
    // Same ring twice is rarely allowed; an empty finger is filled first.
    if (pair.some((w) => w?.id === c.item.id)) return null;
    const open = pair.some((w) => !w);
    replaces = open ? [] : [pair.reduce((a, b) => (gearScore(role, a!) <= gearScore(role, b!) ? a : b))!];
  } else {
    replaces = place.slots.flatMap((s) => worn(s) ?? []);
  }
  const score = gearScore(role, c, hand);
  const before = replaces.reduce((n, w) => n + gearScore(role, w, handOf(w.slot)), 0);
  const gain = score - before;
  if (gain < MIN_GAIN || gain < before * MIN_SHARE) return null;
  return {
    from: c.from,
    itemId: c.item.id,
    name: c.name,
    quality: c.item.quality,
    slot: label,
    replaces,
    score,
    gain,
    gainPercent: before > 0 ? Math.round((gain / before) * 100) : null,
    changes: changesOf(c, replaces, role, hand),
    effects: c.effects,
    price: c.price,
    quest: c.quest,
    choice: c.choice,
    checkable: c.checkable,
  };
}

/** The best few per slot: worth checking against Blizzard's item pages. */
export function shortlist(pairs: { candidate: Candidate; upgrade: Upgrade }[], perSlot = 4): Candidate[] {
  const bySlot = new Map<string, { candidate: Candidate; upgrade: Upgrade }[]>();
  for (const p of pairs) {
    const key = `${p.upgrade.from}:${p.upgrade.slot}`;
    bySlot.set(key, [...(bySlot.get(key) ?? []), p]);
  }
  return [...bySlot.values()].flatMap((l) => l.sort((a, b) => b.upgrade.gain - a.upgrade.gain).slice(0, perSlot).map((p) => p.candidate));
}

/** One upgrade per slot, biggest gain first. Of two nearly as good, the cheaper one. */
export function bestPerSlot(upgrades: Upgrade[]): Upgrade[] {
  const best = new Map<string, Upgrade>();
  for (const u of [...upgrades].sort((a, b) => b.gain - a.gain)) {
    const top = best.get(u.slot);
    if (!top) best.set(u.slot, u);
    else if (u.price !== null && top.price !== null && u.gain >= top.gain * 0.9 && u.price < top.price * 0.8) best.set(u.slot, u);
  }
  return [...best.values()].sort((a, b) => b.gain - a.gain);
}
