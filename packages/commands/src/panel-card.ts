/**
 * The picture at the top of the pinned panel: gold (optional), a 48-hour
 * market line and the top three deals as item icons with a profit percentage
 * and a colored dot (green = buy now, yellow = watch). Drawn as SVG and turned
 * into a PNG, like the price chart, so it looks the same on every phone.
 *
 * The small drawing helpers at the top (icon tile, dot, sparkline, PNG) are
 * meant to be shared with the other picture replies.
 */
import { esc, fonts } from "./chart";

// ---------------------------------------------------------------------------
// Shared card pieces
// ---------------------------------------------------------------------------

/** Dark surface that reads well in Discord's dark theme and as a card in the light one. */
export const CARD = {
  surface: "#1e1f22",
  tile: "#2b2d31",
  line: "#3a3c42",
  text: "#f2f3f5",
  muted: "#a3a6aa",
  gold: "#f0b232",
  good: "#23a55a",
  watch: "#f0b232",
  bad: "#f23f43",
  blue: "#5865f2",
};

export type DotKind = "good" | "watch" | "bad";
const DOT_COLOR: Record<DotKind, string> = { good: CARD.good, watch: CARD.watch, bad: CARD.bad };

const f = (n: number) => (Math.round(n * 10) / 10).toString();

/** A colored status dot with a soft halo. */
export function statusDot(x: number, y: number, r: number, kind: DotKind): string {
  const c = DOT_COLOR[kind];
  return `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r * 1.7)}" fill="${c}" opacity="0.18"/><circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="${c}"/>`;
}

/** An item icon in a rounded tile; a colored first letter when there is no icon. */
export function iconTile(x: number, y: number, size: number, dataUri: string | null, fallback: string, border = CARD.line): string {
  const r = Math.round(size * 0.18);
  const id = `clip${Math.round(x)}_${Math.round(y)}`;
  if (dataUri) {
    return [
      `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}"/></clipPath>`,
      `<image x="${x}" y="${y}" width="${size}" height="${size}" href="${dataUri}" clip-path="url(#${id})" preserveAspectRatio="xMidYMid slice"/>`,
      `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="none" stroke="${border}" stroke-width="3"/>`,
    ].join("");
  }
  const letter = (fallback.trim()[0] ?? "?").toUpperCase();
  return [
    `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="${CARD.line}" stroke="${border}" stroke-width="3"/>`,
    `<text x="${f(x + size / 2)}" y="${f(y + size * 0.67)}" text-anchor="middle" font-size="${Math.round(size * 0.5)}" font-weight="bold" fill="${CARD.text}">${esc(letter)}</text>`,
  ].join("");
}

/**
 * A line over evenly spaced values, filled to the bottom, with a dot on the
 * last value. `minSpan` keeps tiny wiggles from filling the whole height.
 */
export function sparkline(values: readonly number[], x: number, y: number, w: number, h: number, color: string, minSpan = 0): string {
  if (values.length < 2) return "";
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < minSpan) {
    const mid = (hi + lo) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  const span = hi - lo || 1;
  const pts = values.map((v, i) => [x + (i / (values.length - 1)) * w, y + h - ((v - lo) / span) * h] as const);
  const line = pts.map(([px, py], i) => `${i ? "L" : "M"}${f(px)} ${f(py)}`).join(" ");
  const last = pts[pts.length - 1]!;
  return [
    `<path d="${line} L${f(x + w)} ${f(y + h)} L${f(x)} ${f(y + h)} Z" fill="${color}" opacity="0.14"/>`,
    `<path d="${line}" fill="none" stroke="${color}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`,
    `<circle cx="${f(last[0])}" cy="${f(last[1])}" r="7" fill="${color}" stroke="${CARD.tile}" stroke-width="3"/>`,
  ].join("");
}

/** SVG to PNG with the bundled DejaVu fonts; null if the renderer is unavailable. */
export async function renderCardPng(svg: string, width: number): Promise<Buffer | null> {
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    const r = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: fonts(), defaultFontFamily: "DejaVu Sans" }, fitTo: { mode: "width", value: width } });
    return Buffer.from(r.render().asPng());
  } catch {
    return null;
  }
}

/** Icon picture bytes by URL, kept for the life of the process (icons never change). */
const iconBytes = new Map<string, string>();
const ICON_FETCH_MS = 2500;

/**
 * The item's icon as a data URI that can be drawn inside an SVG, or null (no
 * icon source, not known yet, or the download was slow or failed).
 */
export async function iconDataUri(
  env: { icons?: { within(itemId: number, waitMs: number): Promise<string | null> } },
  itemId: number,
  waitMs: number,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const url = env.icons ? await env.icons.within(itemId, waitMs) : null;
  return url ? iconUriFromUrl(url, fetchImpl) : null;
}

/** Download an https icon once and keep it as a data URI. */
export async function iconUriFromUrl(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!url.startsWith("https://")) return null;
  const hit = iconBytes.get(url);
  if (hit) return hit;
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(ICON_FETCH_MS) });
    if (!res.ok) return null;
    const type = res.headers.get("content-type")?.split(";")[0]?.trim() || (url.endsWith(".png") ? "image/png" : "image/jpeg");
    if (!/^image\/(jpeg|png)$/.test(type)) return null;
    const uri = `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
    if (iconBytes.size > 2000) iconBytes.clear();
    iconBytes.set(url, uri);
    return uri;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The panel card
// ---------------------------------------------------------------------------

export interface PanelCardDeal {
  name: string;
  /** Return on cost in basis points (3800 = 38%). */
  roiBps: number | null;
  /** Green = buy now, yellow = watch. */
  dot: DotKind;
  icon: string | null;
}

export interface PanelCardData {
  /** e.g. "Normal Horde US" */
  house: string;
  /** e.g. "3:05 PM" */
  updated: string;
  /** Owner's worth in copper, shown only when they chose to. */
  goldCopper?: number | null;
  /** Typical-price ratio per hour over the last 48 hours (1 = normal). */
  market: number[];
  deals: PanelCardDeal[];
  /** Market data is old: deals are hidden and a yellow badge says so. */
  stale?: string | null;
  /** Data credit shown in small print, e.g. "Prices: Blizzard". */
  credit?: string | null;
}

export const PANEL_W = 960;
export const PANEL_H = 540;

/** Whole gold with thousands separators: "1,234g"; under 1g it shows silver. */
export function bigGold(copper: number): string {
  if (Math.abs(copper) >= 10_000) return `${Math.floor(copper / 10_000).toLocaleString("en-US")}g`;
  if (Math.abs(copper) >= 100) return `${Math.floor(copper / 100)}s`;
  return `${copper}c`;
}

export function roiText(bps: number | null): string {
  if (bps === null) return "—";
  const p = bps / 100;
  return `+${Math.abs(p) >= 100 ? Math.round(p).toLocaleString("en-US") : p.toFixed(p >= 10 ? 0 : 1)}%`;
}

/** Fit a name to about `max` characters. */
function short(name: string, max: number): string {
  return name.length <= max ? name : `${name.slice(0, max - 1).trimEnd()}…`;
}

/** A gold coin: two circles and a highlight. */
function coin(cx: number, cy: number, r: number): string {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${CARD.gold}"/><circle cx="${cx}" cy="${cy}" r="${f(r * 0.68)}" fill="none" stroke="#c88a12" stroke-width="${f(r * 0.16)}"/><circle cx="${f(cx - r * 0.3)}" cy="${f(cy - r * 0.32)}" r="${f(r * 0.16)}" fill="#ffe7a3"/>`;
}

/** Up or down arrow as a triangle. */
function arrow(x: number, y: number, size: number, up: boolean, color: string): string {
  const h = size;
  const w = size * 1.1;
  return up
    ? `<path d="M${f(x)} ${f(y + h)} L${f(x + w / 2)} ${f(y)} L${f(x + w)} ${f(y + h)} Z" fill="${color}"/>`
    : `<path d="M${f(x)} ${f(y)} L${f(x + w / 2)} ${f(y + h)} L${f(x + w)} ${f(y)} Z" fill="${color}"/>`;
}

export function panelCardSvg(d: PanelCardData): string {
  const W = PANEL_W;
  const H = PANEL_H;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans">`);
  out.push(`<rect width="${W}" height="${H}" rx="28" fill="${CARD.surface}"/>`);

  // Header: coin + house on the left, updated time on the right.
  out.push(coin(52, 50, 20));
  out.push(`<text x="86" y="60" font-size="28" font-weight="bold" fill="${CARD.text}">${esc(short(d.house, 30))}</text>`);
  out.push(`<text x="${W - 36}" y="60" text-anchor="end" font-size="24" fill="${CARD.muted}">${esc(d.updated)}</text>`);

  // Left tile: gold (if shown) and the market line.
  const lx = 32;
  const ly = 96;
  const lw = 384;
  const lh = 404;
  out.push(`<rect x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="22" fill="${CARD.tile}"/>`);
  let chartTop = ly + 150;
  if (d.goldCopper !== undefined && d.goldCopper !== null) {
    out.push(coin(lx + 46, ly + 62, 24));
    out.push(`<text x="${lx + 84}" y="${ly + 82}" font-size="56" font-weight="bold" fill="${CARD.gold}">${esc(bigGold(d.goldCopper))}</text>`);
  } else {
    chartTop = ly + 120;
  }

  const m = d.market;
  if (m.length >= 2) {
    const first = m[0]!;
    const last = m[m.length - 1]!;
    const change = Math.round(((last - first) / first) * 100);
    // Falling prices are good for buying: green. Rising: yellow.
    const color = change <= 0 ? CARD.good : CARD.watch;
    const ay = d.goldCopper !== undefined && d.goldCopper !== null ? ly + 104 : ly + 34;
    if (change === 0) out.push(`<rect x="${lx + 28}" y="${ay + 20}" width="34" height="8" rx="4" fill="${CARD.muted}"/>`);
    else out.push(arrow(lx + 28, ay + 6, 34, change > 0, color));
    out.push(`<text x="${lx + 76}" y="${ay + 38}" font-size="40" font-weight="bold" fill="${change === 0 ? CARD.text : color}">${Math.abs(change)}%</text>`);
    out.push(`<text x="${lx + lw - 28}" y="${ay + 36}" text-anchor="end" font-size="22" fill="${CARD.muted}">prices · 48h</text>`);
    out.push(sparkline(m, lx + 30, chartTop + 30, lw - 60, ly + lh - chartTop - 70, color, 0.12));
  } else {
    out.push(`<text x="${lx + lw / 2}" y="${chartTop + 120}" text-anchor="middle" font-size="24" fill="${CARD.muted}">building history…</text>`);
  }

  // Right column: the top three deals.
  const rx = 440;
  const rw = W - rx - 32;
  const rowH = 124;
  const gap = 16;
  if (d.stale) {
    out.push(`<rect x="${rx}" y="${ly}" width="${rw}" height="${lh}" rx="22" fill="${CARD.tile}"/>`);
    out.push(statusDot(rx + rw / 2, ly + 150, 22, "watch"));
    out.push(`<text x="${rx + rw / 2}" y="${ly + 240}" text-anchor="middle" font-size="30" font-weight="bold" fill="${CARD.text}">Prices are ${esc(d.stale)} old</text>`);
    out.push(`<text x="${rx + rw / 2}" y="${ly + 284}" text-anchor="middle" font-size="24" fill="${CARD.muted}">Deals come back with fresh data</text>`);
  } else if (!d.deals.length) {
    out.push(`<rect x="${rx}" y="${ly}" width="${rw}" height="${lh}" rx="22" fill="${CARD.tile}"/>`);
    out.push(`<circle cx="${rx + rw / 2}" cy="${ly + 150}" r="40" fill="none" stroke="${CARD.muted}" stroke-width="6"/>`);
    out.push(`<path d="M${rx + rw / 2} ${ly + 126} L${rx + rw / 2} ${ly + 152} L${rx + rw / 2 + 18} ${ly + 164}" fill="none" stroke="${CARD.muted}" stroke-width="6" stroke-linecap="round"/>`);
    out.push(`<text x="${rx + rw / 2}" y="${ly + 250}" text-anchor="middle" font-size="30" font-weight="bold" fill="${CARD.text}">No deals right now</text>`);
  } else {
    d.deals.slice(0, 3).forEach((deal, i) => {
      const y = ly + i * (rowH + gap);
      out.push(`<rect x="${rx}" y="${y}" width="${rw}" height="${rowH}" rx="22" fill="${CARD.tile}"/>`);
      out.push(iconTile(rx + 18, y + 18, 88, deal.icon, deal.name, deal.dot === "good" ? CARD.good : CARD.watch));
      out.push(`<text x="${rx + 126}" y="${y + 54}" font-size="26" fill="${CARD.text}">${esc(short(deal.name, 17))}</text>`);
      out.push(`<text x="${rx + 126}" y="${y + 100}" font-size="38" font-weight="bold" fill="${deal.dot === "good" ? CARD.good : CARD.watch}">${esc(roiText(deal.roiBps))}</text>`);
      out.push(statusDot(rx + rw - 44, y + rowH / 2, 16, deal.dot));
    });
  }

  // Footer: what the dots mean, and the data credit.
  const fy = H - 14;
  out.push(statusDot(lx + 10, fy - 8, 7, "good"));
  out.push(`<text x="${lx + 26}" y="${fy}" font-size="20" fill="${CARD.muted}">buy</text>`);
  out.push(statusDot(lx + 92, fy - 8, 7, "watch"));
  out.push(`<text x="${lx + 108}" y="${fy}" font-size="20" fill="${CARD.muted}">watch</text>`);
  if (d.credit) out.push(`<text x="${W - 36}" y="${fy}" text-anchor="end" font-size="18" fill="${CARD.muted}">${esc(short(d.credit, 60))}</text>`);

  out.push(`</svg>`);
  return out.join("");
}
