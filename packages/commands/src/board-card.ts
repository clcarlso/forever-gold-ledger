import { CARD, fit, fitSize, frame, iconTile, statusDot, text, textWidth } from "./card";

/**
 * The market board: the whole auction house on one picture, a tile per
 * category (ores, bars, herbs...) with how many items are up, how many are
 * cheap right now and how prices compare with usual. It is the starting
 * screen; the buttons under it open each category's table.
 */

export interface BoardTile {
  label: string;
  icon: string | null;
  listed: number;
  /** Items 10%+ under usual now. */
  below: number;
  /** Median "now vs usual" across the category, bps; null without history. */
  vsUsualBps: number | null;
}

export interface BoardCardData {
  title: string;
  /** "412 items up · 37 below usual" */
  subtitle: string;
  tiles: BoardTile[];
  footer: string;
}

export const BOARD_W = 1260;
const L = 44;
const R = BOARD_W - 44;
const COLS = 3;
const GAP = 16;
const TILE_W = (R - L - GAP * (COLS - 1)) / COLS;
const TILE_H = 132;
const ICON = 68;
const FOOT = 22;

/** How a category's prices sit against usual, in words and color. */
export function boardMood(bps: number | null): { label: string; color: string; tone: "good" | "bad" | "neutral" } {
  if (bps === null) return { label: "no usual price yet", color: CARD.muted, tone: "neutral" };
  const p = Math.round(Math.abs(bps) / 100);
  if (bps <= -500) return { label: `${p}% under usual`, color: CARD.green, tone: "good" };
  if (bps >= 500) return { label: `${p}% over usual`, color: CARD.red, tone: "bad" };
  return { label: "usual prices", color: CARD.muted, tone: "neutral" };
}

export function boardCardSvg(d: BoardCardData): string {
  const body: string[] = [];
  const ts = fitSize(d.title, 640, 50, 36, true);
  body.push(text(L + 10, 78, d.title, { size: ts, bold: true }));
  body.push(text(R, 76, fit(d.subtitle, R - L - textWidth(d.title, ts, true) - 50, 30), { size: 30, fill: CARD.muted, anchor: "end" }));

  const top = 112;
  d.tiles.forEach((t, i) => {
    const x = L + (i % COLS) * (TILE_W + GAP);
    const y = top + Math.floor(i / COLS) * (TILE_H + GAP);
    const none = t.listed === 0;
    const mood = boardMood(none ? null : t.vsUsualBps);
    body.push(`<rect x="${x}" y="${y}" width="${TILE_W}" height="${TILE_H}" rx="16" fill="${CARD.raised}"${none ? ` opacity="0.55"` : ""}/>`);
    if (!none && mood.tone !== "neutral") body.push(`<rect x="${x}" y="${y + 14}" width="6" height="${TILE_H - 28}" rx="3" fill="${mood.color}"/>`);
    body.push(iconTile(x + 20, y + (TILE_H - ICON) / 2, ICON, t.icon, t.label));
    const tx = x + 20 + ICON + 18;
    const maxW = x + TILE_W - 16 - tx;
    const ls = fitSize(t.label, maxW, 31, 24, true);
    body.push(text(tx, y + 44, fit(t.label, maxW, ls, true), { size: ls, bold: true, fill: none ? CARD.muted : CARD.text }));
    if (none) {
      body.push(text(tx, y + 84, "none listed", { size: 25, fill: CARD.muted }));
      return;
    }
    const count = `${t.listed.toLocaleString("en-US")} up`;
    body.push(text(tx, y + 82, count, { size: 25, fill: CARD.text }));
    if (t.below > 0) {
      const cx = tx + textWidth(count, 25) + 24;
      body.push(statusDot(cx, y + 73, 9, "good"));
      body.push(text(cx + 16, y + 82, fit(`${t.below} cheap`, x + TILE_W - 14 - (cx + 16), 25, true), { size: 25, bold: true, fill: CARD.green }));
    }
    body.push(text(tx, y + 116, fit(mood.label, maxW, 23), { size: 23, fill: mood.color }));
  });
  const rows = Math.ceil(d.tiles.length / COLS);
  return frame(top + rows * (TILE_H + GAP) + 4, body, CARD.gold, d.footer, BOARD_W, FOOT);
}
