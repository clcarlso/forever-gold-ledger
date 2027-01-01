import { CARD, fit, fitSize, frame, iconTile, money, text, textWidth, tile, wrap } from "./card";
import { BROWSE_W } from "./browse-card";
import { QUALITY_COLOR } from "./character-card";
import type { GearFacts } from "./gear-text";
import { WOW, heading, headingWidth } from "./wow";

/**
 * The /browse picture for weapons and armor by what they do: each item's
 * stats, random suffixes, effects, set and description, with the price small
 * in the corner. Rows are as tall as what they have to say.
 */
export interface GearListCardData {
  title: string;
  subtitle: string;
  corner: string;
  rows: { name: string; icon: string | null; price: number; facts: GearFacts | null }[];
  footer: string;
}

const W = BROWSE_W;
const L = 44;
const R = W - 44;
const ICON = 64;
const TEXT_X = L + 20 + ICON + 20;
const TEXT_W = R - 20 - TEXT_X;
const LINE = 31;
/** What a picture row holds; the item's own card has the rest. */
const VERSIONS = 3;
const EFFECT_LINES = 3;

function rowSvg(y: number, r: GearListCardData["rows"][number]): { svg: string; height: number } {
  const f = r.facts;
  const color = f ? (QUALITY_COLOR[f.quality] ?? CARD.text) : CARD.text;
  const out: string[] = [];
  const nameMax = TEXT_W - 210;
  const size = fitSize(r.name, nameMax, 31, 24, true);
  let base = y + 38;
  out.push(text(TEXT_X, base, fit(r.name, nameMax, size, true), { size, bold: true, fill: color }));
  out.push(money(R - 20, base, r.price, { size: 26, bold: true, anchor: "end" }));
  const add = (s: string, o: { fill: string; size?: number; bold?: boolean }, lines = 1) => {
    for (const l of lines > 1 ? wrap(s, TEXT_W, o.size ?? 24, lines) : [fit(s, TEXT_W, o.size ?? 24, o.bold)]) {
      base += LINE;
      out.push(text(TEXT_X, base, l, { size: 24, ...o }));
    }
  };
  if (!f) add("Nothing published about this item yet", { fill: CARD.muted });
  else {
    if (f.kind) add(f.kind, { fill: CARD.muted, size: 23 });
    if (f.weapon) add(f.weapon, { fill: CARD.text });
    if (f.stats.length) add(f.stats.join(" · "), { fill: CARD.text, size: 25 }, 2);
    for (const v of f.versions.slice(0, VERSIONS)) {
      base += LINE;
      out.push(text(TEXT_X, base, v.suffix, { size: 24, bold: true, fill: color }));
      const x = TEXT_X + textWidth(v.suffix, 24, true) + 18;
      out.push(text(x, base, fit(v.stats.join(" · "), R - 190 - x, 24), { size: 24 }));
      out.push(money(R - 20, base, v.price, { size: 22, anchor: "end", numberFill: CARD.muted }));
    }
    if (f.versions.length > VERSIONS) add(`and ${f.versions.length - VERSIONS} more versions: tap the item for the list`, { fill: CARD.muted, size: 22 });
    for (const e of f.effects.slice(0, 3)) add(e, { fill: WOW.green }, EFFECT_LINES);
    if (f.set) add(`Set: ${f.set.name}${f.set.bonuses.length ? ` · ${f.set.bonuses[0]}` : ""}`, { fill: CARD.gold, size: 23 }, 2);
    if (f.flavor) add(`"${f.flavor}"`, { fill: CARD.gold, size: 22 });
    if (f.note) add(f.note, { fill: CARD.muted, size: 22 });
  }
  const height = Math.max(base - y + 18, ICON + 24);
  return { svg: tile(L, y, R - L, height) + iconTile(L + 20, y + 14, ICON, r.icon, r.name, f ? color : undefined) + out.join(""), height };
}

export function gearListCardSvg(d: GearListCardData): string {
  const body: string[] = [];
  const ts = fitSize(d.title, 440, 50, 34, true);
  body.push(heading(L + 10, 76, d.title, ts));
  const subX = L + 10 + headingWidth(d.title, ts) + 24;
  body.push(text(subX, 74, d.subtitle, { size: 30, fill: CARD.muted }));
  const cornerMax = Math.max(300, R - (subX + textWidth(d.subtitle, 30) + 30));
  const cs = fitSize(d.corner, cornerMax, 26, 19);
  body.push(text(R, 74, fit(d.corner, cornerMax, cs), { size: cs, fill: CARD.muted, anchor: "end" }));
  let y = 104;
  for (const r of d.rows) {
    const { svg, height } = rowSvg(y, r);
    body.push(svg);
    y += height + 8;
  }
  return frame(y + 10, body, CARD.blue, d.footer, W, 22);
}
