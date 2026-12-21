import { CARD, text } from "./card";

/**
 * /price on one picture: the summary card and every detail page, stacked in
 * one column (or a grid), each with a colored title. Pages drawn with their own item
 * header get it cropped off (`cropTop`) so the name and price show once.
 */

export interface DashboardSection {
  title: string;
  color: string;
  svg: string;
  /** Pixels to cut from the top of the section (its own header). */
  cropTop?: number;
}

const GAP = 28;
const TITLE_H = 64;

function size(svg: string): { w: number; h: number } {
  return { w: Number(/width="([\d.]+)"/.exec(svg)?.[1] ?? 1200), h: Number(/height="([\d.]+)"/.exec(svg)?.[1] ?? 600) };
}

/** Nest a whole card SVG at (x, y), cropping `cropTop` off its top. */
function place(svg: string, x: number, y: number, cropTop: number): { svg: string; h: number } {
  const { w, h } = size(svg);
  const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  const vh = h - cropTop;
  return { svg: `<svg x="${x}" y="${y}" width="${w}" height="${vh}" viewBox="0 ${cropTop} ${w} ${vh}" overflow="hidden">${inner}</svg>`, h: vh };
}

export function dashboardSvg(sections: DashboardSection[], columns = 2): string {
  const colW = Math.max(...sections.map((s) => size(s.svg).w));
  const W = GAP + columns * (colW + GAP);
  const out: string[] = [];
  let y = GAP;
  for (let i = 0; i < sections.length; i += columns) {
    const row = sections.slice(i, i + columns);
    let rowH = 0;
    row.forEach((s, j) => {
      const x = GAP + j * (colW + GAP);
      const titled = !!s.title;
      if (titled) out.push(text(x + 8, y + 46, s.title.toUpperCase(), { size: 40, bold: true, fill: s.color }));
      const p = place(s.svg, x, y + (titled ? TITLE_H : 0), s.cropTop ?? 0);
      out.push(p.svg);
      rowH = Math.max(rowH, p.h + (titled ? TITLE_H : 0));
    });
    y += rowH + GAP;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${y}" viewBox="0 0 ${W} ${y}" font-family="DejaVu Sans"><rect width="${W}" height="${y}" fill="#111214"/>${out.join("")}</svg>`;
}
