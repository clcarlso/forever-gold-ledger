import type { ClassTalentTree } from "@fgl/market";
import { CARD, iconTile, text, textWidth, tile } from "./card";
import { WOW, heading } from "./wow";

/** The three talent trees side by side, as on the game's talent pane. */
export interface TreePanel {
  name: string;
  points: number;
  nodes: (ClassTalentTree["nodes"][number] & { rank: number; image: string | null })[];
}

const GAP = 16;
const COLS = 4;
const ICON = 60;
const ROW = 84;
const TOP = 84;
const OFF = 0.32;

export function talentPanels(left: number, top: number, width: number, panels: TreePanel[]): { svg: string; height: number } {
  const w = (width - GAP * (panels.length - 1)) / panels.length;
  const rows = Math.max(...panels.flatMap((p) => p.nodes.map((n) => n.row))) + 1;
  const height = TOP + rows * ROW + 12;
  const pitch = (w - 24) / COLS;
  const out: string[] = [];
  panels.forEach((p, i) => {
    const x = left + i * (w + GAP);
    out.push(tile(x, top, w, height));
    out.push(heading(x + 20, top + 46, p.name, 30, p.points ? {} : { fill: CARD.muted }));
    out.push(text(x + w - 20, top + 46, String(p.points), { size: 32, bold: true, fill: p.points ? CARD.text : CARD.muted, anchor: "end" }));
    const cx = (col: number) => x + 12 + pitch * (col + 0.5);
    const cy = (row: number) => top + TOP + ROW * row + ICON / 2;
    const byId = new Map(p.nodes.map((n) => [n.id, n]));
    // Lines first, so icons cover their ends.
    for (const n of p.nodes)
      for (const u of n.unlocks) {
        const to = byId.get(u);
        if (!to) continue;
        const color = to.rank ? CARD.gold : WOW.frame;
        out.push(`<path d="M${cx(n.col).toFixed(1)} ${cy(n.row)}H${cx(to.col).toFixed(1)}V${cy(to.row)}" fill="none" stroke="${color}" stroke-width="6" stroke-opacity="${to.rank ? 1 : 0.55}"/>`);
      }
    for (const n of p.nodes) {
      const ix = cx(n.col) - ICON / 2;
      const iy = cy(n.row) - ICON / 2;
      const full = n.rank >= n.maxRank;
      if (!n.rank) {
        // Solid behind the faded icon, so a line doesn't shine through.
        out.push(`<rect x="${ix.toFixed(1)}" y="${iy}" width="${ICON}" height="${ICON}" rx="4" fill="${WOW.surface}"/><g opacity="${OFF}">${iconTile(ix, iy, ICON, n.image, n.name)}</g>`);
        continue;
      }
      const color = full ? CARD.gold : CARD.green;
      const label = `${n.rank}/${n.maxRank}`;
      const lw = textWidth(label, 21, true) + 12;
      out.push(iconTile(ix, iy, ICON, n.image, n.name, color));
      out.push(`<rect x="${(ix + ICON + 8 - lw).toFixed(1)}" y="${iy + ICON - 17}" width="${lw.toFixed(1)}" height="25" rx="5" fill="${WOW.shadow}" stroke="${color}" stroke-width="1.5"/>`);
      out.push(text(ix + ICON + 8 - lw / 2, iy + ICON + 3, label, { size: 21, bold: true, fill: color, anchor: "middle" }));
    }
  });
  return { svg: out.join(""), height };
}
