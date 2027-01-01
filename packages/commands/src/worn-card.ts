import { CARD, fit, fitSize, frame, iconTile, text, textWidth, tile, wrap } from "./card";
import { QUALITY_COLOR, classColor, header, type Header } from "./character-card";
import type { GearFacts } from "./gear-text";
import { WOW, heading } from "./wow";

/** Every worn item with what it gives, in two columns, for /character's Item stats page. */
export interface WornCardData extends Header {
  /** All items' stats added up. */
  totals: string[];
  items: { name: string; icon: string | null; facts: GearFacts; enchants: string[] }[];
  sets: { name: string; bonuses: { pieces: number; text: string; on: boolean }[] }[];
  footer: string;
}

const W = 1200;
const L = 44;
const R = W - 44;
const GAP = 16;
const COL = (R - L - GAP) / 2;
const ICON = 60;
const LINE = 29;

/** Lines of "a · b · c" that break only between parts, never inside "+130 bonus armor". */
function wrapParts(parts: string[], room: number, size: number, bold = false): string[] {
  const lines: string[] = [];
  for (const p of parts) {
    const last = lines[lines.length - 1];
    const next = last === undefined ? p : `${last} · ${p}`;
    if (last !== undefined && textWidth(next, size, bold) <= room) lines[lines.length - 1] = next;
    else lines.push(fit(p, room, size, bold));
  }
  return lines;
}

function itemTile(x: number, y: number, it: WornCardData["items"][number]): { svg: string; height: number } {
  const f = it.facts;
  const color = QUALITY_COLOR[f.quality] ?? CARD.text;
  const tx = x + 16 + ICON + 16;
  const room = COL - (tx - x) - 16;
  const size = fitSize(it.name, room, 27, 21, true);
  let base = y + 34;
  const out = [text(tx, base, fit(it.name, room, size, true), { size, bold: true, fill: color })];
  const add = (lines: string[], fill: string, size: number) => {
    for (const l of lines) {
      base += LINE;
      out.push(text(tx, base, l, { size, fill }));
    }
  };
  if (f.kind) add(wrapParts(f.kind.split(" · "), room, 21), CARD.muted, 21);
  if (f.weapon) add(wrapParts(f.weapon.split(" · "), room, 22), CARD.text, 22);
  add(wrapParts(f.stats, room, 23), CARD.text, 23);
  for (const e of it.enchants) add(wrap(`Enchant: ${e}`, room, 21, 2), CARD.blue, 21);
  for (const e of f.effects) add(wrap(e, room, 21, 5), WOW.green, 21);
  const height = Math.max(base - y + 18, ICON + 30);
  return { svg: tile(x, y, COL, height) + iconTile(x + 16, y + 15, ICON, it.icon, it.name, color) + out.join(""), height };
}

export function wornCardSvg(d: WornCardData): string {
  const body = header(d);
  let y = 150;
  if (d.totals.length) {
    const lines = wrapParts(d.totals, R - L - 40, 25, true);
    const h = 62 + lines.length * 34;
    body.push(tile(L, y, R - L, h), text(L + 20, y + 36, "All items together, without enchants and set bonuses", { size: 22, fill: CARD.muted }));
    lines.forEach((l, i) => body.push(text(L + 20, y + 72 + i * 34, l, { size: 25, bold: true })));
    y += h + GAP;
  }
  // Down the left column to about half the height, then the right one.
  const half = d.items.reduce((a, it) => a + itemTile(0, 0, it).height + 10, 0) / 2;
  const at = [y, y];
  let col = 0;
  for (const it of d.items) {
    const { height } = itemTile(0, 0, it);
    if (col === 0 && at[0]! - y + height / 2 > half) col = 1;
    body.push(itemTile(L + col * (COL + GAP), at[col]!, it).svg);
    at[col]! += height + 10;
  }
  y = Math.max(...at);
  for (const s of d.sets) {
    y += 40;
    body.push(heading(L, y, s.name, 30));
    for (const b of s.bonuses)
      for (const l of wrap(`(${b.pieces}) ${b.text}`, R - L, 23, 3)) {
        y += 32;
        body.push(text(L, y, l, { size: 23, fill: b.on ? WOW.green : CARD.muted }));
      }
    y += 12;
  }
  return frame(y + 8, body, classColor(d.className), d.footer, W, 24);
}
