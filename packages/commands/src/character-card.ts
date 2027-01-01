import { CARD, WIDE_W, chipRow, fit, fitSize, frame, iconTile, line, moneySpans, span, text, textWidth, tile, wrap, type ChipItem } from "./card";
import { talentPanels, type TreePanel } from "./talent-card";
import { WOW, heading, headingWidth } from "./wow";

/**
 * Pictures for /character and /source: the gear sheet, the page with talents
 * and reputations, gear upgrades, where an item comes from and quest chains.
 */

const W = WIDE_W;
const L = 44;
const R = W - 44;
const FOOT = 24;

/** Item name colors by quality, as in the game (blue and purple a little lighter, to read on dark brown). */
export const QUALITY_COLOR = ["#9d9d9d", "#ffffff", WOW.green, WOW.blue, WOW.purple, "#ff8000", "#e6cc80"];
const quality = (q: number) => QUALITY_COLOR[q] ?? CARD.text;

const CLASS_COLOR: Record<string, string> = { warrior: "#c79c6e", paladin: "#f58cba", hunter: "#abd473", rogue: "#fff569", priest: "#ffffff", shaman: "#4a8fe8", mage: "#69ccf0", warlock: "#9482c9", druid: "#ff7d0a" };
export const classColor = (name: string) => CLASS_COLOR[name] ?? CARD.yellow;

export interface Header {
  name: string;
  /** "Level 46 Undead Warrior · Guild". */
  line: string;
  className: string;
}

export function header(h: Header, right?: string): string[] {
  const color = classColor(h.className);
  const size = Math.min(56, Math.floor((56 * 640) / Math.max(640, headingWidth(h.name, 56))));
  const out = [heading(L, 82, h.name, size, { fill: color }), text(L, 122, fit(h.line, 760, 28), { size: 28, fill: CARD.muted })];
  if (right) out.push(text(R, 82, right, { size: 32, bold: true, fill: CARD.gold, anchor: "end" }));
  return out;
}

// ---------------------------------------------------------------------------
// Gear
// ---------------------------------------------------------------------------

export interface GearCell {
  label: string;
  name: string | null;
  icon: string | null;
  quality: number;
  /** Green line under the name: the enchant. */
  note: string | null;
}

export interface GearCardData extends Header {
  /** Seven cells down each side, then three weapons. */
  left: GearCell[];
  right: GearCell[];
  weapons: GearCell[];
  /** The character with a clear background (1600 × 1200), or null. */
  picture: string | null;
  /** "Protection 32 / Fury 5". */
  talents: string | null;
  chips: ChipItem[];
  footer: string;
}

const SIDE_W = 392;
const CELL = 76;

function gearCell(x: number, y: number, w: number, c: GearCell): string {
  const out = [iconTile(x, y, 62, c.icon, c.name ?? c.label, c.name ? quality(c.quality) : undefined)];
  const tx = x + 76;
  const room = w - 76;
  if (!c.name) {
    out.push(text(tx, y + 40, `${c.label}: empty`, { size: 24, fill: CARD.muted }));
    return out.join("");
  }
  const size = fitSize(c.name, room, 26, c.note ? 18 : 21, true);
  const lines = c.note ? [] : wrap(c.name, room, size * 1.08, 2);
  // A long name with nothing under it takes two lines.
  if (lines.length > 1) {
    lines.forEach((l, i) => out.push(text(tx, y + 27 + i * 27, fit(l, room, 22, true), { size: 22, bold: true, fill: quality(c.quality) })));
    return out.join("");
  }
  out.push(text(tx, y + (c.note ? 27 : 40), fit(c.name, room, size, true), { size, bold: true, fill: quality(c.quality) }));
  if (c.note) out.push(text(tx, y + 55, fit(c.note, room, 21), { size: 21, fill: CARD.green }));
  return out.join("");
}

export function gearCardSvg(d: GearCardData): string {
  const body = header(d, d.talents ?? undefined);
  const top = 150;
  const midX = L + SIDE_W;
  const midW = W - 2 * (L + SIDE_W);
  const rows = Math.max(d.left.length, d.right.length);
  const h = rows * CELL;
  body.push(tile(midX - 6, top, midW + 12, h - 12));
  // The character stands in the middle of a big empty picture: show only that part.
  if (d.picture) body.push(`<svg x="${midX}" y="${top + 4}" width="${midW}" height="${h - 20}" viewBox="530 360 480 690" preserveAspectRatio="xMidYMid meet"><image x="0" y="0" width="1600" height="1200" href="${d.picture}"/></svg>`);
  else body.push(text(midX + midW / 2, top + h / 2, "No picture", { size: 26, fill: CARD.muted, anchor: "middle" }));
  d.left.forEach((c, i) => body.push(gearCell(L, top + i * CELL, SIDE_W - 20, c)));
  d.right.forEach((c, i) => body.push(gearCell(W - L - SIDE_W + 20, top + i * CELL, SIDE_W - 20, c)));
  const wy = top + h + 10;
  const ww = (R - L - 40) / 3;
  d.weapons.forEach((c, i) => body.push(gearCell(L + i * (ww + 20), wy, ww, c)));
  let y = wy + 84;
  for (let i = 0; i < d.chips.length; i += 6) {
    body.push(chipRow(L, y, R - L, d.chips.slice(i, i + 6), 1.2));
    y += 78 * 1.2 + 12;
  }
  return frame(y + 4, body, classColor(d.className), d.footer, W, FOOT);
}

// ---------------------------------------------------------------------------
// Talents, professions, reputations
// ---------------------------------------------------------------------------

export interface AboutCardData extends Header {
  trees: { name: string; points: number; talents: { name: string; rank: number }[] }[];
  /** The class's whole trees with icons; empty falls back to a list of names. */
  panels: TreePanel[];
  professions: { name: string; points: number; max: number }[];
  reputations: { name: string; standing: string; tier: number; value: number; max: number }[];
  footer: string;
}

function bar(x: number, y: number, w: number, share: number, color: string): string {
  const filled = Math.max(0, Math.min(1, share)) * w;
  return `<rect x="${x}" y="${y}" width="${w}" height="12" rx="6" fill="${WOW.surface}"/>${filled > 0 ? `<rect x="${x}" y="${y}" width="${filled.toFixed(1)}" height="12" rx="6" fill="${color}"/>` : ""}`;
}

const standingColor = (standing: string) => (/hated|hostile|unfriendly/i.test(standing) ? CARD.red : /neutral/i.test(standing) ? CARD.yellow : CARD.green);

export function aboutCardSvg(d: AboutCardData): string {
  const body = header(d);
  const colW = (R - L - 30) / 2;
  const x2 = L + colW + 30;
  let y = 180;
  let ly = y;
  if (d.panels.length) {
    const p = talentPanels(L, 150, R - L, d.panels);
    body.push(p.svg);
    y = 150 + p.height + 56;
    ly = y;
  } else {
    body.push(heading(L, y, "Talents", 34));
    ly += 20;
  }
  if (!d.panels.length && !d.trees.length) body.push(text(L, ly + 30, "None picked", { size: 26, fill: CARD.muted }));
  for (const t of d.panels.length ? [] : d.trees) {
    body.push(text(L, ly + 32, `${t.name}: ${t.points}`, { size: 28, bold: true }));
    ly += 44;
    const words = t.talents.map((x) => (x.rank > 1 ? `${x.name} ${x.rank}` : x.name)).join(", ");
    for (const l of wrap(words, colW, 23, 7)) {
      body.push(text(L, ly + 22, l, { size: 23, fill: CARD.muted }));
      ly += 31;
    }
    ly += 12;
  }
  if (!d.panels.length) ly += 30;
  body.push(heading(L, ly, "Professions", 34));
  ly += 18;
  if (!d.professions.length) body.push(text(L, ly + 30, "None learned", { size: 26, fill: CARD.muted }));
  for (const p of d.professions) {
    body.push(text(L, ly + 30, p.name, { size: 25 }));
    body.push(text(L + colW, ly + 30, `${p.points} / ${p.max}`, { size: 25, bold: true, anchor: "end" }));
    body.push(bar(L, ly + 40, colW, p.max ? p.points / p.max : 0, CARD.yellow));
    ly += 64;
  }
  body.push(heading(x2, y, "Reputation", 34));
  let ry = y + 18;
  if (!d.reputations.length) body.push(text(x2, ry + 30, "None yet", { size: 26, fill: CARD.muted }));
  for (const r of d.reputations) {
    const color = standingColor(r.standing);
    const right = r.max ? `${r.standing} ${r.value.toLocaleString("en-US")}/${r.max.toLocaleString("en-US")}` : r.standing;
    body.push(text(x2, ry + 30, fit(r.name, colW - textWidth(right, 23) - 20, 25), { size: 25 }));
    body.push(text(x2 + colW, ry + 30, right, { size: 23, fill: color, anchor: "end" }));
    body.push(bar(x2, ry + 40, colW, r.max ? r.value / r.max : 1, color));
    ry += 64;
  }
  y = Math.max(ly, ry) + 10;
  return frame(y, body, classColor(d.className), d.footer, W, FOOT);
}

// ---------------------------------------------------------------------------
// Upgrades
// ---------------------------------------------------------------------------

export interface UpgradeCell {
  slot: string;
  name: string;
  icon: string | null;
  quality: number;
  /** "+23%", "New" for an empty slot, "Better" when what is worn scores nothing. */
  gain: string;
  /** Copper, or null for a quest reward. */
  price: number | null;
  /** Quest it comes from, when there is no price. */
  quest: string | null;
  changes: { text: string; up: boolean }[];
  replaces: string | null;
}

export interface UpgradesCardData extends Header {
  /** "Weighed for Protection Warrior: stamina, armor…". */
  role: string;
  auctions: UpgradeCell[];
  quests: UpgradeCell[];
  /** Shown in place of auctions when there are none. */
  none: string;
  footer: string;
}

const UP_H = 196;

function upgradeCell(x: number, y: number, w: number, c: UpgradeCell): string {
  const out = [tile(x, y, w, UP_H), iconTile(x + 20, y + 20, 76, c.icon, c.name, quality(c.quality))];
  const tx = x + 112;
  const right = x + w - 20;
  const gainW = textWidth(c.gain, 32, true);
  // The name has the whole line: its ending ("of the Bear") says what the item does.
  const room = right - tx;
  const size = fitSize(c.name, room, 28, 20, true);
  out.push(text(tx, y + 48, fit(c.name, room, size, true), { size, bold: true, fill: quality(c.quality) }));
  out.push(text(right, y + 90, c.gain, { size: 32, bold: true, fill: CARD.green, anchor: "end" }));
  if (c.price !== null) out.push(line(tx, y + 86, 26, span(`${c.slot} · `, { fill: CARD.muted }) + moneySpans(c.price, 26, { bold: true })));
  else out.push(text(tx, y + 86, fit(`${c.slot} · ${c.quest ?? ""}`, room - gainW - 14, 24), { size: 24, fill: CARD.gold }));
  // As many stat changes as fit on one line.
  let used = 0;
  const parts: string[] = [];
  for (const ch of c.changes) {
    const word = `${parts.length ? "   " : ""}${ch.text}`;
    const ww = textWidth(word, 24);
    if (used + ww > w - 40) break;
    used += ww;
    parts.push(span(`${parts.length ? "\u00a0\u00a0 " : ""}${ch.text}`, { fill: ch.up ? CARD.green : CARD.red }));
  }
  out.push(line(x + 20, y + 134, 24, parts.join("")));
  out.push(text(x + 20, y + 172, fit(c.replaces ? `replaces ${c.replaces}` : "fills an empty slot", w - 40, 22), { size: 22, fill: CARD.muted }));
  return out.join("");
}

function grid(cells: UpgradeCell[], top: number, body: string[]): number {
  const w = (R - L - 24) / 2;
  cells.forEach((c, i) => body.push(upgradeCell(L + (i % 2) * (w + 24), top + Math.floor(i / 2) * (UP_H + 16), w, c)));
  return top + Math.ceil(cells.length / 2) * (UP_H + 16);
}

export function upgradesCardSvg(d: UpgradesCardData): string {
  const body = header(d, "Gear upgrades");
  body.push(text(L, 162, fit(d.role, R - L, 24), { size: 24, fill: CARD.muted }));
  let y = 212;
  body.push(heading(L, y, "On the auction house", 34));
  y += 20;
  if (d.auctions.length) y = grid(d.auctions, y, body);
  else {
    for (const l of wrap(d.none, R - L, 26, 3)) {
      y += 34;
      body.push(text(L, y, l, { size: 26, fill: CARD.muted }));
    }
    y += 24;
  }
  if (d.quests.length) {
    y += 38;
    body.push(heading(L, y, "From quests you haven't done", 34));
    y = grid(d.quests, y + 20, body);
  }
  return frame(y, body, classColor(d.className), d.footer, W, FOOT);
}

// ---------------------------------------------------------------------------
// Where an item comes from, and quest chains
// ---------------------------------------------------------------------------

export interface SourceCardData {
  name: string;
  icon: string | null;
  quality: number | null;
  groups: { title: string; rows: { left: string; right: string | null }[]; more: number }[];
  footer: string;
}

function itemHead(name: string, icon: string | null, q: number | null, sub: string): string[] {
  const size = fitSize(name, R - L - 120, 48, 30, true);
  return [iconTile(L, 42, 92, icon, icon || q !== null ? name : "!", q === null ? undefined : quality(q)), text(L + 114, 84, fit(name, R - L - 120, size, true), { size, bold: true, fill: q === null ? CARD.gold : quality(q) }), text(L + 114, 124, fit(sub, R - L - 120, 27), { size: 27, fill: CARD.muted })];
}

export function sourceCardSvg(d: SourceCardData): string {
  const body = itemHead(d.name, d.icon, d.quality, "Where it comes from");
  let y = 160;
  for (const g of d.groups) {
    y += 34;
    body.push(heading(L, y, g.title, 32));
    y += 16;
    for (const r of g.rows) {
      body.push(tile(L, y, R - L, 54));
      const rw = r.right ? textWidth(r.right, 24) + 20 : 0;
      body.push(text(L + 20, y + 36, fit(r.left, R - L - 40 - rw, 26, true), { size: 26, bold: true }));
      if (r.right) body.push(text(R - 20, y + 36, r.right, { size: 24, fill: CARD.muted, anchor: "end" }));
      y += 62;
    }
    if (g.more > 0) {
      body.push(text(L + 20, y + 24, `and ${g.more.toLocaleString("en-US")} more`, { size: 23, fill: CARD.muted }));
      y += 36;
    }
    y += 12;
  }
  return frame(y, body, CARD.yellow, d.footer, W, FOOT);
}

export interface ChainCell {
  n: number;
  name: string;
  /** "Level 41 · Elite". */
  detail: string;
  /** "Melisara, Hillsbrad Foothills 62.6, 20.7". */
  place: string;
  state: "done" | "active" | "todo";
  /** The quest that gives the item (or the one that was asked for). */
  target: boolean;
  after: boolean;
}

export interface ChainCardData {
  title: string;
  icon: string | null;
  quality: number | null;
  sub: string;
  /** Who starts the chain and where. */
  start: { title: string; who: string; where: string };
  steps: ChainCell[];
  more: number;
  footer: string;
}

const STEP_H = 112;

export function chainCardSvg(d: ChainCardData): string {
  const body = itemHead(d.title, d.icon, d.quality, d.sub);
  // Where it begins, the most useful line, in its own panel.
  body.push(tile(L, 156, R - L, 118));
  body.push(text(L + 22, 190, d.start.title.toUpperCase(), { size: 21, fill: CARD.gold }));
  const ws = fitSize(d.start.who, R - L - 44, 36, 26, true);
  body.push(text(L + 22, 227, fit(d.start.who, R - L - 44, ws, true), { size: ws, bold: true }));
  body.push(text(L + 22, 260, fit(d.start.where, R - L - 44, 26), { size: 26, fill: CARD.muted }));
  const top = 294;
  const two = d.steps.length > 4;
  const cols = two ? 2 : 1;
  const w = (R - L - (two ? 24 : 0)) / cols;
  const perCol = Math.ceil(d.steps.length / cols);
  d.steps.forEach((s, i) => {
    // Down the first column, then the second, so the order reads like a list.
    const x = L + Math.floor(i / perCol) * (w + 24);
    const y = top + (i % perCol) * (STEP_H + 12);
    body.push(tile(x, y, w, STEP_H));
    const color = s.target ? CARD.gold : s.state === "done" ? CARD.green : s.state === "active" ? CARD.blue : WOW.frame;
    if (s.target) body.push(`<rect x="${x}" y="${y}" width="${w}" height="${STEP_H}" rx="8" fill="none" stroke="${CARD.gold}" stroke-width="3"/>`);
    body.push(`<circle cx="${x + 42}" cy="${y + STEP_H / 2}" r="25" fill="${WOW.surface}" stroke="${color}" stroke-width="3"/>`);
    if (s.state === "done") body.push(`<path d="M${x + 30},${y + STEP_H / 2 + 1}l8,9l16,-19" fill="none" stroke="${CARD.green}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`);
    else body.push(text(x + 42, y + STEP_H / 2 + 9, String(s.n), { size: 26, bold: true, fill: color, anchor: "middle" }));
    const tx = x + 84;
    const room = w - 84 - 18;
    const size = fitSize(s.name, room, 28, 22, true);
    body.push(text(tx, y + 36, fit(s.name, room, size, true), { size, bold: true, fill: s.target ? CARD.gold : s.after ? CARD.muted : CARD.text }));
    body.push(text(tx, y + 66, fit(s.detail, room, 22), { size: 22, fill: s.state === "active" ? CARD.blue : CARD.muted }));
    body.push(text(tx, y + 95, fit(s.place, room, 22), { size: 22, fill: CARD.muted }));
  });
  let y = top + perCol * (STEP_H + 12);
  if (d.more > 0) {
    body.push(text(L, y + 24, `and ${d.more} more, listed below the picture`, { size: 24, fill: CARD.muted }));
    y += 36;
  }
  return frame(y, body, CARD.yellow, d.footer, W, FOOT);
}
