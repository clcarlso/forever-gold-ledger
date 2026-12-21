import { CARD, fit, fitSize, frame, iconTile, money, statusDot, text, textWidth, type Tone } from "./card";

/**
 * The /browse picture: a table with one row per item (icon, name, price now,
 * units listed, and how the price compares with usual), lined up in columns
 * so a whole category can be compared at a glance. Wide like the other cards,
 * and ten rows at most so Discord on a phone doesn't shrink it.
 */

export interface BrowseCardRow {
  name: string;
  icon: string | null;
  /** Lowest buyout per unit, copper. */
  price: number;
  quantity: number;
  /** Usual price (7-day median of the lowest), copper; null without history. */
  usual: number | null;
  /** Now vs usual in basis points; null when there is no usual price yet. */
  vsUsualBps: number | null;
}

export interface BrowseCardData {
  title: string;
  /** "10 on the AH" */
  subtitle: string;
  /** "Cheapest first · page 1 of 2" */
  corner: string;
  rows: BrowseCardRow[];
  footer: string;
}

/** A little wider than the other cards to fit the usual-price column. */
export const BROWSE_W = 1260;
const W = BROWSE_W;
const L = 44;
const R = W - 44;
const FOOT = 22;
const ROW_H = 70;
const ICON = 50;
// Column edges: name starts after the icon; numbers are right-aligned to these.
const NAME_X = L + 20 + ICON + 20;
const PRICE_R = 640;
const USUAL_R = 820;
const LISTED_R = 970;
const VS_X = 1000;

/** The comparison word and its color: green under usual, red over, grey about the same. */
export function usualCell(bps: number | null): { label: string; tone: Tone | "none" } {
  if (bps === null) return { label: "new", tone: "none" };
  const p = Math.round(Math.abs(bps) / 100);
  if (bps <= -1000) return { label: `${p}% under`, tone: "good" };
  if (bps >= 1000) return { label: `${p}% over`, tone: "bad" };
  return { label: "usual", tone: "none" };
}

export function browseCardSvg(d: BrowseCardData): string {
  const body: string[] = [];
  const ts = fitSize(d.title, 560, 50, 34, true);
  body.push(text(L + 10, 76, d.title, { size: ts, bold: true }));
  const subX = L + 10 + textWidth(d.title, ts, true) + 24;
  body.push(text(subX, 74, d.subtitle, { size: 30, fill: CARD.muted }));
  const cornerMax = Math.max(300, R - (subX + textWidth(d.subtitle, 30) + 30));
  body.push(text(R, 74, fit(d.corner, cornerMax, 26), { size: 26, fill: CARD.muted, anchor: "end" }));

  // Column headings.
  const hy = 136;
  const head = { size: 22, bold: true, fill: CARD.muted } as const;
  body.push(text(NAME_X, hy, "ITEM", head));
  body.push(text(PRICE_R, hy, "PRICE NOW", { ...head, anchor: "end" }));
  body.push(text(USUAL_R, hy, "USUAL", { ...head, anchor: "end" }));
  body.push(text(LISTED_R, hy, "LISTED", { ...head, anchor: "end" }));
  body.push(text(VS_X, hy, "VS USUAL", head));
  body.push(`<rect x="${L}" y="${hy + 14}" width="${R - L}" height="2" fill="${CARD.line}"/>`);

  const top = hy + 24;
  d.rows.forEach((r, i) => {
    const y0 = top + i * ROW_H;
    if (i % 2 === 0) body.push(`<rect x="${L}" y="${y0}" width="${R - L}" height="${ROW_H - 4}" rx="12" fill="${CARD.raised}"/>`);
    const mid = y0 + (ROW_H - 4) / 2;
    const base = mid + 11;
    body.push(iconTile(L + 20, mid - ICON / 2, ICON, r.icon, r.name));
    const nameMax = PRICE_R - 160 - NAME_X;
    const ns = fitSize(r.name, nameMax, 31, 24, true);
    body.push(text(NAME_X, base, fit(r.name, nameMax, ns, true), { size: ns, bold: true }));
    body.push(money(PRICE_R, base, r.price, { size: 31, bold: true, anchor: "end" }));
    if (r.usual !== null) body.push(money(USUAL_R, base, r.usual, { size: 27, anchor: "end", numberFill: CARD.muted }));
    else body.push(text(USUAL_R, base, "–", { size: 27, fill: CARD.muted, anchor: "end" }));
    body.push(text(LISTED_R, base, r.quantity.toLocaleString("en-US"), { size: 27, fill: CARD.text, anchor: "end" }));
    const u = usualCell(r.vsUsualBps);
    if (u.tone === "none") {
      body.push(text(VS_X, base, u.label, { size: 27, fill: CARD.muted }));
    } else {
      body.push(statusDot(VS_X + 10, mid, 10, u.tone));
      body.push(text(VS_X + 30, base, u.label, { size: 27, bold: true, fill: u.tone === "good" ? CARD.green : CARD.red }));
    }
  });
  return frame(top + d.rows.length * ROW_H + 10, body, CARD.blue, d.footer, W, FOOT);
}
