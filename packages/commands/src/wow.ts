import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The shared World of Warcraft look for every picture the bot draws: the
 * game's text colors on the dark brown of its windows, bronze double borders with corner
 * studs, square item slots, and headings in Philosopher, an open font close to
 * the game's own Friz Quadrata. The dashboard uses the same values (apps/web globals.css).
 */

export const WOW = {
  surface: "#120f0c",
  surfaceTop: "#2b241c",
  /** Panels inside a card (rows, tiles, chips). */
  raised: "#211b15",
  raisedEdge: "#5a4a2c",
  line: "#3d3429",
  text: "#ffffff",
  muted: "#c4bcae",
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

/**
 * Like the game, which pairs Friz Quadrata titles with a plain sans for lists
 * and numbers: Open Sans for everything you read, Philosopher for headings only.
 */
export const WOW_FONT = "Open Sans";
export const HEADING_FONT = "Philosopher";
/** Philosopher is small for its point size; headings are drawn this much larger. */
const HEADING_SCALE = 1.12;

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

/** Opening tag of a picture, in the shared font. */
export function svgOpen(width: number, height: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${WOW_FONT}">`;
}

/**
 * Dark brown panel with a bronze double border and a stud in each corner. `accent`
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

/** A panel inside a card: a darker inset with a thin dark-bronze edge. */
export function tile(x: number, y: number, w: number, h: number, o: { rx?: number; opacity?: number } = {}): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.rx ?? 8}" fill="${WOW.raised}" stroke="${WOW.raisedEdge}" stroke-width="2"${o.opacity ? ` opacity="${o.opacity}"` : ""}/>`;
}

/** Gold heading with a dark drop shadow, like the title of a game window. */
export function heading(x: number, y: number, s: string, size: number, o: { fill?: string; anchor?: "start" | "middle" | "end" } = {}): string {
  const a = o.anchor && o.anchor !== "start" ? ` text-anchor="${o.anchor}"` : "";
  const px = Math.round(size * HEADING_SCALE * 10) / 10;
  const d = Math.max(1.5, size / 18);
  const t = (off: number, color: string) => `<text x="${(x + off).toFixed(1)}" y="${(y + off).toFixed(1)}" font-family="${HEADING_FONT}" font-weight="bold" font-size="${px}" fill="${color}"${a}>${esc(s)}</text>`;
  return t(d, WOW.shadow) + t(0, o.fill ?? WOW.gold);
}

// ---------------------------------------------------------------------------
// Fonts and rasterizing
// ---------------------------------------------------------------------------

/** Advance widths (1/100 em) of the characters 32 to 126, from the font files. */
const REGULAR = [26, 27, 42, 65, 57, 85, 73, 23, 31, 31, 55, 57, 27, 32, 27, 38, 57, 57, 57, 57, 57, 57, 57, 57, 57, 57, 27, 27, 57, 57, 57, 44, 90, 65, 65, 63, 73, 56, 52, 73, 74, 29, 28, 63, 53, 91, 77, 78, 61, 78, 63, 55, 56, 74, 61, 93, 60, 58, 57, 33, 38, 33, 57, 43, 30, 57, 62, 49, 62, 57, 35, 55, 62, 27, 27, 55, 27, 94, 62, 61, 62, 62, 42, 48, 38, 62, 52, 80, 54, 52, 47, 38, 55, 38, 57];
const BOLD = [26, 29, 47, 65, 57, 90, 75, 27, 34, 34, 54, 57, 29, 32, 29, 41, 57, 57, 57, 57, 57, 57, 57, 57, 57, 57, 29, 29, 57, 57, 57, 48, 90, 69, 67, 64, 74, 56, 55, 72, 77, 33, 33, 66, 56, 94, 81, 80, 63, 80, 66, 55, 58, 76, 65, 97, 67, 62, 58, 33, 41, 33, 57, 41, 36, 60, 63, 51, 63, 59, 39, 56, 66, 31, 31, 62, 31, 98, 66, 62, 63, 63, 45, 50, 43, 66, 57, 86, 58, 57, 49, 39, 55, 39, 57];
const HEADING = [25, 24, 39, 70, 55, 76, 64, 22, 32, 32, 43, 55, 23, 40, 22, 48, 61, 32, 54, 54, 57, 55, 56, 47, 58, 56, 24, 25, 61, 66, 61, 50, 88, 65, 64, 68, 74, 60, 54, 73, 72, 30, 28, 69, 57, 87, 69, 73, 58, 74, 62, 56, 58, 69, 64, 91, 65, 64, 60, 33, 48, 33, 51, 44, 23, 50, 55, 50, 55, 51, 34, 52, 54, 27, 27, 50, 26, 83, 58, 55, 57, 55, 42, 47, 35, 56, 50, 78, 50, 51, 49, 31, 26, 31, 61];
const OTHER: Record<string, number> = { "×": 57, "·": 29, "–": 50, "—": 100, "…": 85, "≤": 57, "−": 57 };

function measure(s: string, table: number[]): number {
  let w = 0;
  for (const ch of s) w += table[ch.codePointAt(0)! - 32] ?? OTHER[ch] ?? 84;
  return w / 100;
}

/** Rendered width of card text. */
export const textWidth = (s: string, size: number, bold = false): number => measure(s, bold ? BOLD : REGULAR) * size;

/** Rendered width of a heading() of this size. */
export const headingWidth = (s: string, size: number): number => measure(s, HEADING) * size * HEADING_SCALE;

let fontFiles: string[] | null = null;
/**
 * Open Sans and Philosopher, then the arrows they lack, then DejaVu Sans for
 * anything else. The symbols are a letterless cut of DejaVu Sans (packages/
 * commands/fonts): with letters in it, the renderer would swap the font of the
 * whole text ("▼ 9%") instead of the one missing character.
 */
function fonts(): string[] {
  if (!fontFiles) {
    const require = createRequire(import.meta.url);
    // Written out in full: the dashboard's bundler can't follow a computed package name.
    const wow = path.dirname(require.resolve("@expo-google-fonts/philosopher/package.json"));
    const sans = path.dirname(require.resolve("@expo-google-fonts/open-sans/package.json"));
    const dejavu = path.dirname(require.resolve("dejavu-fonts-ttf/package.json"));
    const symbols = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fonts");
    fontFiles = [
      path.join(sans, "500Medium", "OpenSans_500Medium.ttf"),
      path.join(sans, "700Bold", "OpenSans_700Bold.ttf"),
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
