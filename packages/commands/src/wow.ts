import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The shared World of Warcraft look for every picture the bot draws: the
 * game's text colors on a deep navy panel, bronze double borders with corner
 * studs, square item slots, and Philosopher, an open font close to the game's
 * own Friz Quadrata. The dashboard uses the same values (apps/web globals.css).
 */

export const WOW = {
  surface: "#0a0f1f",
  surfaceTop: "#141b33",
  /** Panels inside a card (rows, tiles, chips). */
  raised: "#1a2240",
  raisedEdge: "#4a4130",
  line: "#2b3354",
  text: "#ffffff",
  muted: "#b4b4c4",
  /** Quest-title gold, for headings and money. */
  gold: "#ffd100",
  silver: "#c7c7cf",
  copper: "#eda55f",
  /** "Uncommon" item green. */
  green: "#1eff00",
  red: "#ff4040",
  blue: "#4a9bf0",
  purple: "#b48cf2",
  frameDark: "#5a4a2c",
  frame: "#b8954a",
  frameLight: "#e2c77f",
  shadow: "#000000",
} as const;

export const WOW_FONT = "Philosopher";
/** Philosopher is small for its point size; card text is drawn this much larger. */
export const FONT_SCALE = 1.12;

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

/** Opening tag of a picture, in the shared font. */
export function svgOpen(width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${WOW_FONT}">`;
}

/**
 * Navy panel with a bronze double border and a stud in each corner. `accent`
 * lights the inside of the left edge (green = good, red = bad...). It is one
 * <g class="frame"> so the /price board can lift it off and draw a new one.
 */
export function wowFrame(x: number, y: number, w: number, h: number, accent?: string, s = Math.max(1, w / 900)): string {
  const n = (v: number) => String(Math.round(v * 10) / 10);
  const b = 3 * s;
  const inner = 9 * s;
  const out = [
    `<g class="frame">`,
    `<defs><linearGradient id="wowbg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${WOW.surfaceTop}"/><stop offset="1" stop-color="${WOW.surface}"/></linearGradient></defs>`,
    `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="${n(8 * s)}" fill="${WOW.frameDark}"/>`,
    `<rect x="${n(x + b)}" y="${n(y + b)}" width="${n(w - 2 * b)}" height="${n(h - 2 * b)}" rx="${n(6 * s)}" fill="url(#wowbg)" stroke="${WOW.frame}" stroke-width="${n(b)}"/>`,
    `<rect x="${n(x + inner)}" y="${n(y + inner)}" width="${n(w - 2 * inner)}" height="${n(h - 2 * inner)}" rx="${n(4 * s)}" fill="none" stroke="${WOW.frameLight}" stroke-opacity="0.45" stroke-width="${n(s)}"/>`,
  ];
  if (accent) out.push(`<rect x="${n(x + inner + 3 * s)}" y="${n(y + 28 * s)}" width="${n(5 * s)}" height="${n(Math.max(0, h - 56 * s))}" rx="${n(2.5 * s)}" fill="${accent}"/>`);
  const c = 12 * s;
  const d = 7 * s;
  for (const [cx, cy] of [[x + c, y + c], [x + w - c, y + c], [x + c, y + h - c], [x + w - c, y + h - c]] as const) {
    out.push(`<path d="M${n(cx)},${n(cy - d)}L${n(cx + d)},${n(cy)}L${n(cx)},${n(cy + d)}L${n(cx - d)},${n(cy)}Z" fill="${WOW.frame}" stroke="${WOW.frameDark}" stroke-width="${n(1.5 * s)}"/>`);
    out.push(`<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(2 * s)}" fill="${WOW.frameLight}"/>`);
  }
  out.push(`</g>`);
  return out.join("");
}

/** A panel inside a card: a lighter navy with a thin dark-bronze edge. */
export function tile(x: number, y: number, w: number, h: number, o: { rx?: number; opacity?: number } = {}): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.rx ?? 8}" fill="${WOW.raised}" stroke="${WOW.raisedEdge}" stroke-width="2"${o.opacity ? ` opacity="${o.opacity}"` : ""}/>`;
}

/** Gold heading with a dark drop shadow, like the title of a game window. */
export function heading(x: number, y: number, s: string, size: number, o: { fill?: string; anchor?: "start" | "middle" | "end" } = {}): string {
  const a = o.anchor && o.anchor !== "start" ? ` text-anchor="${o.anchor}"` : "";
  const px = Math.round(size * FONT_SCALE * 10) / 10;
  const d = Math.max(1.5, size / 18);
  const t = (off: number, color: string) => `<text x="${(x + off).toFixed(1)}" y="${(y + off).toFixed(1)}" font-weight="bold" font-size="${px}" fill="${color}"${a}>${esc(s)}</text>`;
  return t(d, WOW.shadow) + t(0, o.fill ?? WOW.gold);
}

// ---------------------------------------------------------------------------
// Fonts and rasterizing
// ---------------------------------------------------------------------------

/** Advance widths (1/100 em) of the characters 32 to 126, from the Philosopher font files. */
const REGULAR = [25, 23, 37, 67, 53, 67, 62, 21, 31, 31, 42, 53, 24, 39, 22, 44, 58, 30, 53, 53, 55, 53, 54, 47, 55, 54, 24, 26, 62, 66, 62, 48, 86, 64, 62, 66, 72, 59, 53, 72, 69, 28, 26, 68, 56, 86, 68, 71, 55, 71, 60, 53, 58, 69, 64, 87, 67, 63, 59, 32, 44, 32, 49, 43, 20, 48, 52, 48, 52, 49, 34, 49, 53, 25, 25, 48, 24, 78, 54, 53, 54, 52, 40, 45, 34, 54, 50, 75, 49, 51, 47, 30, 24, 30, 63];
const BOLD = [25, 24, 39, 70, 55, 76, 64, 22, 32, 32, 43, 55, 23, 40, 22, 48, 61, 32, 54, 54, 57, 55, 56, 47, 58, 56, 24, 25, 61, 66, 61, 50, 88, 65, 64, 68, 74, 60, 54, 73, 72, 30, 28, 69, 57, 87, 69, 73, 58, 74, 62, 56, 58, 69, 64, 91, 65, 64, 60, 33, 48, 33, 51, 44, 23, 50, 55, 50, 55, 51, 34, 52, 54, 27, 27, 50, 26, 83, 58, 55, 57, 55, 42, 47, 35, 56, 50, 78, 50, 51, 49, 31, 26, 31, 61];
const OTHER: Record<string, number> = { "×": 49, "·": 23, "–": 62, "—": 89, "…": 64 };

/** Rendered width of card text (which is drawn FONT_SCALE larger than `size`). */
export function textWidth(s: string, size: number, bold = false): number {
  const table = bold ? BOLD : REGULAR;
  let w = 0;
  for (const ch of s) w += table[ch.codePointAt(0)! - 32] ?? OTHER[ch] ?? 84;
  return (w / 100) * size * FONT_SCALE;
}

let fontFiles: string[] | null = null;
/**
 * Philosopher, then the arrows and math signs it lacks, then DejaVu Sans for
 * anything else. The symbols are a letterless cut of DejaVu Sans (packages/
 * commands/fonts): with letters in it, the renderer would swap the font of the
 * whole text ("▼ 9%") instead of the one missing character.
 */
function fonts(): string[] {
  if (!fontFiles) {
    const require = createRequire(import.meta.url);
    // Written out in full: the dashboard's bundler can't follow a computed package name.
    const wow = path.dirname(require.resolve("@expo-google-fonts/philosopher/package.json"));
    const dejavu = path.dirname(require.resolve("dejavu-fonts-ttf/package.json"));
    const symbols = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fonts");
    fontFiles = [
      path.join(wow, "400Regular", "Philosopher_400Regular.ttf"),
      path.join(wow, "700Bold", "Philosopher_700Bold.ttf"),
      path.join(symbols, "FGLSymbols-Regular.ttf"),
      path.join(symbols, "FGLSymbols-Bold.ttf"),
      path.join(dejavu, "ttf", "DejaVuSans.ttf"),
    ];
  }
  return fontFiles;
}

/** SVG to PNG at `width` pixels. Null when the renderer is unavailable (the reply's text still works). */
export async function rasterize(svg: string, width: number): Promise<Buffer | null> {
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    const r = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: fonts(), defaultFontFamily: WOW_FONT }, fitTo: { mode: "width", value: width } });
    return Buffer.from(r.render().asPng());
  } catch {
    return null;
  }
}
