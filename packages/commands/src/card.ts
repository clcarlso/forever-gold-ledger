import { fonts, esc } from "./chart";

/**
 * Picture-first reply cards. Each reply leads with one image drawn as SVG and
 * rasterized with resvg (bundled DejaVu Sans, so it looks the same everywhere):
 * big numbers, item icons, colored dots and a small trend line, sized to stay
 * readable when Discord on a phone shrinks the image to the screen width.
 *
 * These are the shared pieces; price-card.ts, deals-card.ts and
 * portfolio-card.ts lay them out for each command.
 */

/** Card width in pixels. Discord on a phone shows it at about 45%, so text is at least 24px here. */
export const CARD_W = 720;
/** Width of the wide (landscape) cards: Discord shows a wide picture much larger than a tall one. */
export const WIDE_W = 1200;

export const CARD = {
  surface: "#1e1f22",
  raised: "#2b2d31",
  line: "#3a3c42",
  text: "#f2f3f5",
  muted: "#a3a6aa",
  blue: "#4a9bf0",
  green: "#2fbf55",
  yellow: "#f0b232",
  red: "#f0585a",
  gold: "#f2c94c",
  silver: "#c9ccd1",
  copper: "#d0824a",
} as const;

export type Tone = "good" | "watch" | "bad" | "neutral";

export const TONE_COLOR: Record<Tone, string> = { good: CARD.green, watch: CARD.yellow, bad: CARD.red, neutral: CARD.blue };

const f = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/** Rough rendered width of DejaVu Sans text (average advance ~0.6em, bold ~0.66em). */
export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const ch of s) w += ch === " " ? 0.32 : /[il.,:;'|!]/.test(ch) ? 0.3 : /[mwMW@%]/.test(ch) ? 0.9 : /[A-Z0-9]/.test(ch) ? 0.68 : 0.58;
  return w * size * (bold ? 1.1 : 1);
}

/** Cut text to fit a width, ending with an ellipsis. */
export function fit(s: string, maxWidth: number, size: number, bold = false): string {
  if (textWidth(s, size, bold) <= maxWidth) return s;
  let out = s;
  while (out.length > 1 && textWidth(`${out}…`, size, bold) > maxWidth) out = out.slice(0, -1);
  return `${out.trimEnd()}…`;
}

/** The biggest font size from `size` down to `min` that fits `s` in `maxWidth`. */
export function fitSize(s: string, maxWidth: number, size: number, min: number, bold = false): number {
  let out = size;
  while (out > min && textWidth(s, out, bold) > maxWidth) out -= 1;
  return out;
}

export interface TextOpts {
  size?: number;
  bold?: boolean;
  fill?: string;
  anchor?: "start" | "middle" | "end";
}

export function text(x: number, y: number, s: string, o: TextOpts = {}): string {
  return `<text x="${f(x)}" y="${f(y)}" font-size="${o.size ?? 24}"${o.bold ? ` font-weight="bold"` : ""} fill="${o.fill ?? CARD.text}"${o.anchor && o.anchor !== "start" ? ` text-anchor="${o.anchor}"` : ""}>${esc(s)}</text>`;
}

/** Split copper into WoW coin parts, rounded for reading: drops copper from 1g and silver from 100g. */
export function coins(copper: number): { n: number; unit: "g" | "s" | "c" }[] {
  let c = Math.abs(Math.round(copper));
  if (c >= 1_000_000) c = Math.round(c / 10_000) * 10_000;
  else if (c >= 10_000) c = Math.round(c / 100) * 100;
  const g = Math.floor(c / 10_000);
  const s = Math.floor((c % 10_000) / 100);
  const cc = c % 100;
  const parts: { n: number; unit: "g" | "s" | "c" }[] = [];
  if (g) parts.push({ n: g, unit: "g" });
  if (s) parts.push({ n: s, unit: "s" });
  if (cc || !parts.length) parts.push({ n: cc, unit: "c" });
  return parts;
}

const COIN_COLOR = { g: CARD.gold, s: CARD.silver, c: CARD.copper } as const;

/** Plain string of the rounded amount, e.g. "1,240g" or "3g 20s" (for widths and alt text). */
export function coinText(copper: number, sign = false): string {
  const body = coins(copper).map((p) => `${p.n.toLocaleString("en-US")}${p.unit}`).join(" ");
  return `${copper < 0 ? "-" : sign && copper > 0 ? "+" : ""}${body}`;
}

/**
 * Money as tspans, each unit letter in its coin color like the game: white
 * numbers, a gold "g", silver "s" and copper "c". Put it inside a <text> to mix
 * it with words on one line. `sign` adds "+" for positive amounts.
 */
export function moneySpans(copper: number, size: number, o: { sign?: boolean; numberFill?: string; bold?: boolean } = {}): string {
  const fill = o.numberFill ?? CARD.text;
  const w = o.bold ? ` font-weight="bold"` : "";
  const prefix = copper < 0 ? "-" : o.sign && copper > 0 ? "+" : "";
  return (
    (prefix ? `<tspan fill="${fill}"${w}>${prefix}</tspan>` : "") +
    coins(copper)
      .map((p, i) => `<tspan fill="${fill}"${w}>${i ? " " : ""}${p.n.toLocaleString("en-US")}</tspan><tspan fill="${COIN_COLOR[p.unit]}"${w} font-size="${f(size * 0.8)}">${p.unit}</tspan>`)
      .join("")
  );
}

/** Plain words as a tspan, for lines that mix words and money. */
export function span(s: string, o: { fill?: string; bold?: boolean; size?: number } = {}): string {
  return `<tspan fill="${o.fill ?? CARD.text}"${o.bold ? ` font-weight="bold"` : ""}${o.size ? ` font-size="${o.size}"` : ""}>${esc(s)}</tspan>`;
}

/** A line of mixed tspans (see moneySpans and span). */
export function line(x: number, y: number, size: number, spans: string, anchor?: TextOpts["anchor"]): string {
  return `<text x="${f(x)}" y="${f(y)}" font-size="${size}"${anchor && anchor !== "start" ? ` text-anchor="${anchor}"` : ""}>${spans}</text>`;
}

/** Money on its own line. */
export function money(x: number, y: number, copper: number, o: TextOpts & { sign?: boolean; numberFill?: string } = {}): string {
  const size = o.size ?? 24;
  return line(x, y, size, moneySpans(copper, size, { sign: o.sign, numberFill: o.numberFill ?? o.fill, bold: o.bold }), o.anchor);
}

export function dot(cx: number, cy: number, r: number, color: string): string {
  return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${color}"/>`;
}

/** A dot followed by a word, e.g. a green dot and "Cheap". Returns the svg and its width. */
export function status(x: number, y: number, label: string, tone: Tone, size = 26): { svg: string; width: number } {
  const r = size * 0.34;
  const svg = dot(x + r, y - size * 0.34, r, TONE_COLOR[tone]) + text(x + r * 2 + 10, y, label, { size, bold: true, fill: TONE_COLOR[tone] });
  return { svg, width: r * 2 + 10 + textWidth(label, size, true) };
}

let clipSeq = 0;

/**
 * An item icon in a rounded tile. Without an image (no Blizzard client, or it
 * hasn't arrived yet) the tile shows the item's first letter instead.
 */
export function iconTile(x: number, y: number, size: number, dataUri: string | null, name: string, ring?: string): string {
  const r = Math.round(size * 0.18);
  const out: string[] = [];
  if (dataUri) {
    const id = `ic${++clipSeq}`;
    out.push(`<clipPath id="${id}"><rect x="${f(x)}" y="${f(y)}" width="${size}" height="${size}" rx="${r}"/></clipPath>`);
    out.push(`<image x="${f(x)}" y="${f(y)}" width="${size}" height="${size}" href="${dataUri}" clip-path="url(#${id})" preserveAspectRatio="xMidYMid slice"/>`);
  } else {
    out.push(`<rect x="${f(x)}" y="${f(y)}" width="${size}" height="${size}" rx="${r}" fill="${CARD.raised}"/>`);
    const letter = (name.trim()[0] ?? "?").toUpperCase();
    out.push(text(x + size / 2, y + size * 0.68, letter, { size: Math.round(size * 0.5), bold: true, fill: CARD.muted, anchor: "middle" }));
  }
  out.push(`<rect x="${f(x + 1)}" y="${f(y + 1)}" width="${size - 2}" height="${size - 2}" rx="${r}" fill="none" stroke="${ring ?? CARD.line}" stroke-width="${ring ? 3 : 2}"/>`);
  return out.join("");
}

export interface ChipItem {
  caption: string;
  value?: string;
  /** Money drawn as coins instead of `value`. */
  moneyCopper?: number;
  /** With moneyCopper: "+" on gains. */
  sign?: boolean;
  valueFill?: string;
}

/** A small labelled number: caption above, value below, on a raised pill. The value shrinks to fit. */
export function chip(x: number, y: number, it: ChipItem, width?: number, s = 1): { svg: string; width: number } {
  const valueText = it.moneyCopper !== undefined ? coinText(it.moneyCopper, it.sign) : (it.value ?? "");
  const w = width ?? (Math.max(textWidth(it.caption, 17), textWidth(valueText, 28, true)) + 32) * s;
  const pad = 16 * s;
  const room = w - pad * 2;
  let size = 28 * s;
  while (size > 18 * s && textWidth(valueText, size, true) > room) size -= 1;
  const h = chipHeight(s);
  const out = [`<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${f(14 * s)}" fill="${CARD.raised}"/>`];
  const caption = it.caption.toUpperCase();
  let capSize = 17 * s;
  while (capSize > 13 * s && textWidth(caption, capSize) > room) capSize -= 1;
  out.push(text(x + pad, y + 28 * s, fit(caption, room, capSize), { size: capSize, fill: CARD.muted }));
  out.push(
    it.moneyCopper !== undefined
      ? money(x + pad, y + 62 * s, it.moneyCopper, { size, bold: true, sign: it.sign, numberFill: it.valueFill })
      : text(x + pad, y + 62 * s, fit(valueText, room, size, true), { size, bold: true, fill: it.valueFill ?? CARD.text }),
  );
  return { svg: out.join(""), width: w };
}

/** Height of a chip at scale `s`. */
export const chipHeight = (s = 1) => 78 * s;

/** Lay chips out left to right with a gap; they shrink to share the width evenly. */
export function chipRow(x: number, y: number, width: number, items: ChipItem[], s = 1): string {
  if (!items.length) return "";
  const gap = 12 * s;
  const w = (width - gap * (items.length - 1)) / items.length;
  return items.map((it, i) => chip(x + i * (w + gap), y, it, w, s).svg).join("");
}

/**
 * A trend line through `values` inside the box, with a soft fill under it and
 * an optional dashed reference (the normal price). The last point gets a dot.
 */
export function sparkline(
  values: number[],
  box: { x: number; y: number; w: number; h: number },
  o: { color?: string; reference?: number | null; endColor?: string; levels?: { value: number; color: string; label: string }[]; s?: number } = {},
): string {
  const s = o.s ?? 1;
  const vals = values.filter((v) => Number.isFinite(v));
  if (vals.length < 2) return "";
  const color = o.color ?? CARD.blue;
  const levels = o.levels ?? [];
  let lo = Math.min(...vals, o.reference ?? Infinity, ...levels.map((l) => l.value));
  let hi = Math.max(...vals, o.reference ?? -Infinity, ...levels.map((l) => l.value));
  if (hi === lo) {
    hi += 1;
    lo -= 1;
  }
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;
  const px = (i: number) => box.x + (i / (vals.length - 1)) * box.w;
  const py = (v: number) => box.y + box.h - ((v - lo) / (hi - lo)) * box.h;
  const pts = vals.map((v, i) => `${f(px(i))},${f(py(v))}`);
  const out: string[] = [];
  out.push(`<path d="M${pts.join("L")}L${f(px(vals.length - 1))},${f(box.y + box.h)}L${f(box.x)},${f(box.y + box.h)}Z" fill="${color}" fill-opacity="0.14"/>`);
  if (o.reference !== undefined && o.reference !== null) {
    out.push(`<line x1="${f(box.x)}" x2="${f(box.x + box.w)}" y1="${f(py(o.reference))}" y2="${f(py(o.reference))}" stroke="${CARD.muted}" stroke-width="2" stroke-dasharray="7 6"/>`);
  }
  // Dotted level lines (usual floor and ceiling), named inside the box on the left.
  for (const l of levels) {
    const ly = py(l.value);
    out.push(`<line x1="${f(box.x)}" x2="${f(box.x + box.w)}" y1="${f(ly)}" y2="${f(ly)}" stroke="${l.color}" stroke-width="2.5" stroke-dasharray="2 6" stroke-linecap="round"/>`);
    const above = ly - box.y > 26 * s;
    out.push(text(box.x + 8 * s, above ? ly - 8 * s : ly + 24 * s, l.label, { size: 18 * s, bold: true, fill: l.color }));
  }
  out.push(`<path d="M${pts.join("L")}" fill="none" stroke="${color}" stroke-width="${f(4 * s)}" stroke-linejoin="round" stroke-linecap="round"/>`);
  const last = vals[vals.length - 1]!;
  out.push(`<circle cx="${f(px(vals.length - 1))}" cy="${f(py(last))}" r="${f(8 * s)}" fill="${o.endColor ?? color}" stroke="${CARD.surface}" stroke-width="${f(3 * s)}"/>`);
  return out.join("");
}

/** Up or down arrow with a percent, colored: "▲ 12%". `goodWhenUp` picks green for rises. */
export function change(x: number, y: number, bps: number, o: { size?: number; goodWhenUp?: boolean; anchor?: TextOpts["anchor"] } = {}): string {
  const p = Math.round(Math.abs(bps) / 100);
  const up = bps > 0;
  const flat = p < 1;
  const good = o.goodWhenUp ?? true ? up : !up;
  const fill = flat ? CARD.muted : good ? CARD.green : CARD.red;
  return text(x, y, flat ? "▶ 0%" : `${up ? "▲" : "▼"} ${p.toLocaleString("en-US")}%`, { size: o.size ?? 24, bold: true, fill, anchor: o.anchor });
}

/** The whole card: a rounded dark surface with a colored strip on the left. */
export function frame(height: number, body: string[], accent: string = CARD.blue, footer?: string, width: number = CARD_W, footerSize = 17): string {
  const h = Math.ceil(height + (footer ? footerSize * 2 : 0));
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}" font-family="DejaVu Sans">`,
    `<rect width="${width}" height="${h}" rx="${Math.round(width / 33)}" fill="${CARD.surface}"/>`,
    `<rect x="0" y="0" width="${Math.round(width / 72)}" height="${h}" rx="5" fill="${accent}"/>`,
    ...body,
  ];
  if (footer) out.push(text(width - footerSize * 1.4, h - footerSize, fit(footer, width - 60, footerSize), { size: footerSize, fill: CARD.muted, anchor: "end" }));
  out.push("</svg>");
  return out.join("");
}

/** Rasterize a card. Null when the renderer is unavailable (the reply's short text line still works). */
export async function renderCardPng(svg: string, width?: number): Promise<Buffer | null> {
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    // Small cards render at twice their size so they stay sharp; wide ones (1200+) already are.
    const w = width ?? Number(/width="(\d+)"/.exec(svg)?.[1] ?? CARD_W);
    const r = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: fonts(), defaultFontFamily: "DejaVu Sans" }, fitTo: { mode: "width", value: w >= 1200 ? w : w * 2 } });
    return Buffer.from(r.render().asPng());
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Item icons as embedded images
// ---------------------------------------------------------------------------

/** Anything that can say where an item's icon is (ItemIconCache). */
export interface IconUrlSource {
  within(itemId: number, waitMs: number): Promise<string | null>;
  peek?(itemId: number): string | null;
}

const ICON_HOSTS = new Set(["render.worldofwarcraft.com", "render-us.worldofwarcraft.com", "render-eu.worldofwarcraft.com"]);
const iconBytes = new Map<string, Promise<string | null>>();
const MAX_ICONS = 2_000;

/** Fetch an icon once and keep it as a data URI. Only Blizzard's render host, only images, at most 64 KB. */
export function fetchIconData(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const hit = iconBytes.get(url);
  if (hit) return hit;
  let host: string;
  try {
    const u = new URL(url);
    host = u.protocol === "https:" ? u.hostname : "";
  } catch {
    host = "";
  }
  if (!ICON_HOSTS.has(host)) return Promise.resolve(null);
  const p = (async () => {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(5_000) });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !/^image\/(jpeg|png)$/.test(type.split(";")[0]!.trim())) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 64 * 1024) return null;
      return `data:${type.split(";")[0]!.trim()};base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  })();
  if (iconBytes.size >= MAX_ICONS) iconBytes.delete(iconBytes.keys().next().value!);
  iconBytes.set(url, p);
  // A failure is forgotten so the next reply tries again.
  void p.then((v) => {
    if (v === null) iconBytes.delete(url);
  });
  return p;
}

/**
 * Icons for several items as data URIs, waiting at most `waitMs` in total.
 * Anything slower comes back null (the tile shows a letter) and keeps loading
 * for the next reply.
 */
export async function iconImages(source: IconUrlSource | undefined, itemIds: number[], waitMs: number, fetchImpl?: typeof fetch): Promise<Map<number, string | null>> {
  const out = new Map<number, string | null>(itemIds.map((id) => [id, null]));
  if (!source || !itemIds.length) return out;
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  const work = Promise.all(
    itemIds.map(async (id) => {
      const url = await source.within(id, Math.max(0, waitMs - (Date.now() - started)));
      if (!url) return;
      const data = await fetchIconData(url, fetchImpl);
      out.set(id, data);
    }),
  );
  try {
    await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
  return new Map(out);
}

/** One item's icon as a data URI, or null (no icon source, unknown item or too slow). */
export async function iconDataUri(env: { icons?: IconUrlSource }, itemId: number, waitMs: number): Promise<string | null> {
  return (await iconImages(env.icons, [itemId], waitMs)).get(itemId) ?? null;
}

/** A status dot by tone: green good, yellow watch, red bad, blue neutral. */
export function statusDot(cx: number, cy: number, r: number, tone: Tone): string {
  return dot(cx, cy, r, TONE_COLOR[tone]);
}

export { esc };

/** Break text into lines that fit a width (by the same rough measure as fit). */
export function wrap(s: string, maxWidth: number, size: number, maxLines = 3): string[] {
  const words = s.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, size) <= maxWidth || !cur) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = fit(`${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`, maxWidth, size);
    return kept;
  }
  return lines;
}

/** A card with a title and a short message, for empty states ("No deals right now"). */
export function messageCard(title: string, message: string, tone: Tone, footer?: string, width = CARD_W): string {
  const s = width / CARD_W;
  const body = [statusDot(48 * s, 62 * s, 13 * s, tone), text(76 * s, 72 * s, fit(title, width - 110 * s, 34 * s, true), { size: 34 * s, bold: true })];
  const lines = wrap(message, width - 80 * s, 24 * s, 4);
  lines.forEach((l, i) => body.push(text(36 * s, (124 + i * 34) * s, l, { size: 24 * s, fill: CARD.muted })));
  return frame((124 + lines.length * 34) * s, body, TONE_COLOR[tone], footer, width, 17 * s);
}
