import { WOW, heading, svgOpen, wowFrame } from "./wow";

/**
 * /price on one picture: the summary card and every detail page, stacked in
 * one column (or a grid), each with a gold title. Pages drawn with their own item
 * header get it cropped off (`cropTop`) so the name and price show once.
 */

export interface DashboardSection {
  title: string;
  svg: string;
  /** Pixels to cut from the top of the section (its own header). */
  cropTop?: number;
}

const GAP = 28;
const TITLE_H = 64;

function size(svg: string): { w: number; h: number } {
  return { w: Number(/width="([\d.]+)"/.exec(svg)?.[1] ?? 1200), h: Number(/height="([\d.]+)"/.exec(svg)?.[1] ?? 600) };
}

/** Room above a cropped section, so its first row clears the frame. */
const CROP_PAD = 34;

/** Nest a whole card SVG at (x, y), cropping `cropTop` off its top and drawing its frame anew around what is left. */
function place(svg: string, x: number, y: number, cropTop: number): { svg: string; h: number } {
  const { w, h } = size(svg);
  if (!cropTop) return { svg: `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" overflow="hidden">${inner(svg)}</svg>`, h };
  const vh = h - cropTop;
  const body = inner(svg).replace(/<g class="frame">.*?<\/g>/, "");
  return {
    svg: wowFrame(x, y, w, vh + CROP_PAD) + `<svg x="${x}" y="${y + CROP_PAD}" width="${w}" height="${vh}" viewBox="0 ${cropTop} ${w} ${vh}" overflow="hidden">${body}</svg>`,
    h: vh + CROP_PAD,
  };
}

const inner = (svg: string) => svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");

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
      if (titled) out.push(heading(x + 8, y + 46, s.title.toUpperCase(), 40));
      const p = place(s.svg, x, y + (titled ? TITLE_H : 0), s.cropTop ?? 0);
      out.push(p.svg);
      rowH = Math.max(rowH, p.h + (titled ? TITLE_H : 0));
    });
    y += rowH + GAP;
  }
  return `${svgOpen(W, y)}<rect width="${W}" height="${y}" fill="${WOW.surface}"/>${out.join("")}</svg>`;
}
