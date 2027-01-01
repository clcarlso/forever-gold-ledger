import { csvRecords } from "./vendor-prices";

/**
 * "Equip:", "Use:" and "Chance on hit:" texts of items, from the game's own
 * tables. An item names its spells, and a spell's text has blanks the game
 * fills in when it shows a tooltip: "$s1" is the first effect's size, "$d" how
 * long it lasts, "$1300240s1" the same of another spell.
 *
 * A text with a blank this doesn't know is left out (see `unread`), so a
 * tooltip never shows a wrong or half-filled number.
 */
export interface EffectCsv {
  itemEffect: string;
  itemXItemEffect: string;
  spell: string;
  spellEffect: string;
  spellMisc: string;
  spellDuration: string;
  spellRadius: string;
  spellRange: string;
  spellAuraOptions: string;
  spellCooldowns: string;
  itemSetSpell: string;
}

export interface ItemEffects {
  effects: string[];
  /** Some effect has a text that couldn't be worked out. */
  unread: boolean;
}

interface SpellPart {
  base: number;
  variance: number;
  period: number;
  radius: number;
  targets: number;
  amplitude: number;
  trigger: number;
}
interface Spell {
  text: string;
  parts: Map<number, SpellPart>;
  duration: number;
  range: number;
  procChance: number;
  /** Shortest time between two procs. */
  procWait: number;
  charges: number;
  stacks: number;
  cooldown: number;
}

function* pick(csv: string, names: string[]): Generator<string[]> {
  let at: number[] | null = null;
  for (const r of csvRecords(csv)) {
    if (!at) {
      at = names.map((n) => r.indexOf(n));
      const missing = names.filter((_, i) => at![i] === -1);
      if (missing.length) throw new Error(`A spell table has no ${missing.join(", ")} column`);
      continue;
    }
    yield at.map((i) => r[i] ?? "");
  }
}

/** "1.5 sec", "30 sec", "2 min", "1 hour". */
function timeText(ms: number): string {
  const s = ms / 1000;
  const n = (v: number) => String(Math.round(v * 100) / 100);
  if (s < 60) return `${n(s)} sec`;
  if (s < 3600) return `${n(s / 60)} min`;
  return s === 3600 ? "1 hour" : `${n(s / 3600)} hrs`;
}

/** As on a tooltip's cooldown: "1 Min 30 Sec", "6 Hr". */
function cooldownText(ms: number): string {
  const s = Math.round(ms / 1000);
  const parts: [number, string][] = [[Math.floor(s / 86_400), "Day"], [Math.floor((s % 86_400) / 3600), "Hr"], [Math.floor((s % 3600) / 60), "Min"], [s % 60, "Sec"]];
  return parts.filter(([n]) => n).map(([n, w]) => `${n} ${w}${w === "Day" && n > 1 ? "s" : ""}`).join(" ");
}

/** + − × ÷ and brackets only; null for anything else. */
function sum(text: string): number | null {
  const t = text.match(/\d+(?:\.\d+)?|[-+*/()]/g) ?? [];
  if (t.join("") !== text.replace(/\s/g, "")) return null;
  let i = 0;
  const atom = (): number => {
    const x = t[i++];
    if (x === "(") {
      const v = add();
      if (t[i++] !== ")") return NaN;
      return v;
    }
    if (x === "-") return -atom();
    return x === undefined ? NaN : Number(x);
  };
  const times = (): number => {
    let v = atom();
    while (t[i] === "*" || t[i] === "/") v = t[i++] === "*" ? v * atom() : v / atom();
    return v;
  };
  const add = (): number => {
    let v = times();
    while (t[i] === "+" || t[i] === "-") v = t[i++] === "+" ? v + times() : v - times();
    return v;
  };
  const v = add();
  return i === t.length && Number.isFinite(v) ? v : null;
}

const BLANK = /\$(?:([*/])(\d+(?:\.\d+)?);)?(\d+)?([a-zA-Z])(\d)?/g;

export class SpellTexts {
  private readonly spells = new Map<number, Spell>();
  private readonly ofItem = new Map<number, { spell: number; trigger: number; cooldown: number; order: number }[]>();
  private readonly ofSet = new Map<number, { spell: number; pieces: number }[]>();

  static async load(csv: EffectCsv, pause: () => Promise<void> = async () => {}): Promise<SpellTexts> {
    const t = new SpellTexts();
    const links = new Map<number, { spell: number; trigger: number; cooldown: number; order: number }>();
    for (const [id, order, trigger, cool, category, spell] of pick(csv.itemEffect, ["ID", "LegacySlotIndex", "TriggerType", "CoolDownMSec", "CategoryCoolDownMSec", "SpellID"]))
      links.set(Number(id), { spell: Number(spell), trigger: Number(trigger), order: Number(order), cooldown: Math.max(Number(cool), Number(category), 0) });
    for (const [item, effect] of pick(csv.itemXItemEffect, ["ItemID", "ItemEffectID"])) {
      const e = links.get(Number(effect));
      if (!e) continue;
      const list = t.ofItem.get(Number(item));
      if (list) list.push(e);
      else t.ofItem.set(Number(item), [e]);
    }
    for (const [set, spell, pieces] of pick(csv.itemSetSpell, ["ItemSetID", "SpellID", "Threshold"])) {
      const list = t.ofSet.get(Number(set)) ?? [];
      list.push({ spell: Number(spell), pieces: Number(pieces) });
      t.ofSet.set(Number(set), list.sort((a, b) => a.pieces - b.pieces));
    }
    await pause();
    for (const [id, text] of pick(csv.spell, ["ID", "Description_lang"])) t.spells.set(Number(id), { text: text!, parts: new Map(), duration: 0, range: 0, procChance: 0, procWait: 0, charges: 0, stacks: 0, cooldown: 0 });
    await pause();
    const radius = new Map([...pick(csv.spellRadius, ["ID", "Radius"])].map(([id, r]) => [Number(id), Number(r)]));
    for (const [spell, index, base, variance, period, r0, r1, targets, amplitude, trigger, difficulty] of pick(csv.spellEffect, ["SpellID", "EffectIndex", "EffectBasePointsF", "Variance", "EffectAuraPeriod", "EffectRadiusIndex_0", "EffectRadiusIndex_1", "EffectChainTargets", "EffectAmplitude", "EffectTriggerSpell", "DifficultyID"])) {
      if (Number(difficulty)) continue;
      t.spells.get(Number(spell))?.parts.set(Number(index) + 1, { base: Number(base), variance: Number(variance), period: Number(period), radius: radius.get(Number(r0)) || radius.get(Number(r1)) || 0, targets: Number(targets), amplitude: Number(amplitude), trigger: Number(trigger) });
    }
    await pause();
    const durations = new Map([...pick(csv.spellDuration, ["ID", "Duration"])].map(([id, d]) => [Number(id), Number(d)]));
    const ranges = new Map([...pick(csv.spellRange, ["ID", "RangeMax_0"])].map(([id, r]) => [Number(id), Number(r)]));
    for (const [spell, duration, range] of pick(csv.spellMisc, ["SpellID", "DurationIndex", "RangeIndex"])) {
      const s = t.spells.get(Number(spell));
      if (s) [s.duration, s.range] = [durations.get(Number(duration)) ?? 0, ranges.get(Number(range)) ?? 0];
    }
    await pause();
    for (const [spell, chance, charges, stacks, wait] of pick(csv.spellAuraOptions, ["SpellID", "ProcChance", "ProcCharges", "CumulativeAura", "ProcCategoryRecovery"])) {
      const s = t.spells.get(Number(spell));
      if (s) [s.procChance, s.charges, s.stacks, s.procWait] = [Number(chance), Number(charges), Number(stacks), Number(wait)];
    }
    for (const [spell, own, category] of pick(csv.spellCooldowns, ["SpellID", "RecoveryTime", "CategoryRecoveryTime"])) {
      const s = t.spells.get(Number(spell));
      if (s) s.cooldown = Math.max(Number(own), Number(category));
    }
    return t;
  }

  private blank(own: number, letter: string, index: number, scale: (n: number) => number): string | null {
    const s = this.spells.get(own);
    if (!s) return null;
    const part = s.parts.get(index || 1);
    const num = (n: number) => String(Math.round(Math.abs(scale(n)) * 100) / 100);
    // To three places first, so 88.49999… counts as 88.5.
    const whole = (n: number) => String(Math.round(Math.round(Math.abs(scale(n)) * 1000) / 1000));
    const low = part ? part.base * (1 - part.variance / 2) : 0;
    const high = part ? part.base * (1 + part.variance / 2) : 0;
    switch (letter) {
      case "s":
      case "S": {
        if (!part) return null;
        if (!part.variance) return whole(part.base);
        // A negative size (damage taken off) has its ends the other way around.
        const [a, b] = [Math.min(Math.abs(low), Math.abs(high)), Math.max(Math.abs(low), Math.abs(high))].map((n) => whole(n));
        return a === b ? a! : `${a} to ${b}`;
      }
      case "m":
      case "w":
        return part ? whole(low) : null;
      case "M":
        return part ? whole(high) : null;
      case "o":
        return part?.period && s.duration > 0 ? whole(part.base * Math.floor(s.duration / part.period)) : null;
      case "t":
      case "T":
        return part?.period ? num(part.period / 1000) : null;
      case "a":
      case "A":
        return part?.radius ? num(part.radius) : null;
      case "x":
        return part?.targets ? num(part.targets) : null;
      case "e":
        return part?.amplitude ? num(part.amplitude) : null;
      case "d":
      case "D":
        return s.duration > 0 ? timeText(s.duration) : null;
      case "r":
      case "R":
        return s.range ? num(s.range) : null;
      case "h":
      case "H":
        return s.procChance ? num(s.procChance) : null;
      case "n":
      case "N":
        return s.charges ? num(s.charges) : null;
      case "u":
      case "U":
        return s.stacks ? num(s.stacks) : null;
      default:
        return null;
    }
  }

  /** A spell's text with its blanks filled in; null when it has none or one can't be. */
  text(id: number): string | null {
    const s = this.spells.get(id);
    if (!s?.text.trim()) return null;
    let bad = false;
    const fill = (t: string) =>
      t.replace(BLANK, (_all, op: string | undefined, by: string | undefined, other: string | undefined, letter: string, index: string | undefined) => {
        const scale = (n: number) => (op === "/" ? n / Number(by) : op === "*" ? n * Number(by) : n);
        const v = this.blank(other ? Number(other) : id, letter, Number(index ?? 0), scale);
        if (v === null) bad = true;
        return v ?? "";
      });
    // "$lcharge:charges;" follows the number before it; take it out of the way of the blanks first.
    let out = s.text.replace(/\$[lL]([^:;$]*):([^;$]*);/g, "\u0001$1\u0002$2\u0003");
    out = out.replace(/\$\{([^}]*)\}(?:\.(\d))?/g, (_all, inner: string, places: string | undefined) => {
      const v = sum(fill(inner));
      if (v === null) bad = true;
      return v === null ? "" : places ? Math.abs(v).toFixed(Number(places)) : String(Math.round(Math.abs(v) * 100) / 100);
    });
    out = out.replace(/\$(\d+)?proccooldown/gi, (_all, other: string | undefined) => {
      const wait = this.spells.get(other ? Number(other) : id)?.procWait ?? 0;
      if (!wait) bad = true;
      return String(wait / 1000);
    });
    out = fill(out);
    out = out.replace(/(\d+(?:\.\d+)?)([^\d\u0001]*)\u0001([^\u0002]*)\u0002([^\u0003]*)\u0003/g, (_all, n: string, between: string, one: string, many: string) => `${n}${between}${Number(n) === 1 ? one : many}`);
    if (bad || /[$\u0001-\u0003]/.test(out)) return null;
    out = out.replace(/\b\d{4,}\b/g, (n) => Number(n).toLocaleString("en-US"));
    return out.replace(/\|c[0-9a-fA-F]{8}|\|r/g, "").replace(/\s*[\r\n]+\s*/g, " ").trim();
  }

  forItem(itemId: number): ItemEffects {
    const effects: string[] = [];
    let unread = false;
    for (const e of [...(this.ofItem.get(itemId) ?? [])].sort((a, b) => a.order - b.order)) {
      const word = e.trigger === 0 || e.trigger === 5 ? "Use" : e.trigger === 1 ? "Equip" : e.trigger === 2 ? "Chance on hit" : null;
      const s = this.spells.get(e.spell);
      // A spell without text is the game's own bookkeeping; tooltips don't show it either.
      if (!word || !s?.text.trim()) continue;
      const text = this.text(e.spell);
      if (!text) {
        unread = true;
        continue;
      }
      const cool = word === "Use" ? e.cooldown || s.cooldown : 0;
      effects.push(`${word}: ${text}${cool >= 1000 ? ` (${cooldownText(cool)} Cooldown)` : ""}`);
    }
    return { effects, unread };
  }

  /** What wearing pieces of a set gives. */
  forSet(setId: number): { pieces: number; text: string }[] {
    return (this.ofSet.get(setId) ?? []).flatMap((b) => {
      const text = this.text(b.spell);
      return text ? [{ pieces: b.pieces, text }] : [];
    });
  }
}
