import { createRequire } from "node:module";
import path from "node:path";
import type { PriceSignals, PriceTrend, TrendVerdict } from "@fgl/engine";

/**
 * Price trend chart for /price: hourly lowest buyout as a line, the normal range
 * (middle half of hours) as a band, the median as a dashed reference line and the
 * current price as a dot. Drawn as SVG and rasterized to PNG with resvg (bundled
 * DejaVu Sans, so it looks the same on Windows, Linux and in Docker).
 */

const W = 800;
const H = 400;
const PAD = { left: 96, right: 150, top: 24, bottom: 52 };

// Dark surface: reads well in Discord's dark theme and as a card in the light theme.
const C = {
  surface: "#1e1f22",
  grid: "#34363c",
  text: "#efefef",
  muted: "#9c9c9c",
  line: "#338ced",
  band: "#338ced",
  good: "#0aac23",
  bad: "#eb6263",
};

const VERDICT_COLOR: Record<TrendVerdict, string> = {
  "very-cheap": C.good,
  cheap: C.good,
  normal: C.line,
  pricey: C.bad,
  "very-pricey": C.bad,
  unknown: C.line,
};

/** Short money label for axes: "125g", "1g 20s", "45s", "30c". */
export function axisMoney(copper: number): string {
  const c = Math.round(copper);
  if (c >= 1_000_000) return `${Math.round(c / 10_000).toLocaleString("en-US")}g`;
  if (c >= 10_000) {
    const g = Math.floor(c / 10_000);
    const s = Math.round((c - g * 10_000) / 100);
    return s ? (s === 100 ? `${g + 1}g` : `${g}g ${s}s`) : `${g}g`;
  }
  if (c >= 100) {
    const s = Math.floor(c / 100);
    const r = c - s * 100;
    return r ? `${s}s ${r}c` : `${s}s`;
  }
  return `${c}c`;
}

function niceStep(range: number, ticks: number): number {
  const raw = Math.max(1, range / ticks);
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * mag >= raw) return Math.max(1, Math.round(m * mag));
  return Math.round(10 * mag);
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function dateLabel(d: Date, timeZone: string, withHour: boolean): string {
  return withHour
    ? d.toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric" })
    : d.toLocaleDateString("en-US", { timeZone, month: "short", day: "numeric" });
}

/** Rolling median over the previous `hours` (by time, so gaps are respected). */
function rollingMedian(pts: readonly { observedAt: Date; minUnitPrice: number }[], hours: number): number[] {
  const out: number[] = [];
  let start = 0;
  for (let i = 0; i < pts.length; i++) {
    const t = pts[i]!.observedAt.getTime();
    while (pts[start]!.observedAt.getTime() <= t - hours * 3_600_000) start++;
    const w = pts.slice(start, i + 1).map((p) => p.minUnitPrice).sort((a, b) => a - b);
    const m = w.length >> 1;
    out.push(w.length % 2 ? w[m]! : (w[m - 1]! + w[m]!) / 2);
  }
  return out;
}

/** The chart as an SVG document (also used by tests). Null when there is nothing to draw. */
export interface ChartOptions {
  timeZone?: string;
  credit?: string;
  /** Draws the usual floor (support) and ceiling (resistance) as dotted lines. */
  signals?: PriceSignals | null;
}

export function trendSvg(trend: PriceTrend, opts: ChartOptions = {}): string | null {
  const pts = trend.points;
  if (pts.length < 2 || trend.median === null) return null;
  const timeZone = opts.timeZone ?? "America/Chicago";
  const prices = pts.map((p) => p.minUnitPrice).sort((a, b) => a - b);
  // Clip rare spikes (one 1c or 999g listing) so the normal range stays readable.
  const q = (f: number) => prices[Math.min(prices.length - 1, Math.max(0, Math.floor(f * (prices.length - 1))))]!;
  const support = opts.signals?.levels.support ?? null;
  const resistance = opts.signals?.levels.resistance ?? null;
  let lo = Math.min(q(0.02), trend.p25!, trend.current ?? Infinity, support ?? Infinity);
  let hi = Math.max(q(0.98), trend.p75!, trend.current ?? -Infinity, resistance ?? -Infinity);
  if (hi === lo) {
    lo = Math.max(0, lo * 0.9);
    hi = hi * 1.1 + 1;
  }
  const step = niceStep(hi - lo, 4);
  lo = Math.max(0, Math.floor((lo - (hi - lo) * 0.06) / step) * step);
  hi = Math.ceil((hi + (hi - lo) * 0.06) / step) * step;

  const t0 = pts[0]!.observedAt.getTime();
  const t1 = pts[pts.length - 1]!.observedAt.getTime();
  const pw = W - PAD.left - PAD.right;
  const ph = H - PAD.top - PAD.bottom;
  const x = (t: number) => PAD.left + ((t - t0) / Math.max(1, t1 - t0)) * pw;
  const y = (v: number) => PAD.top + ph - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * ph;
  const f = (n: number) => n.toFixed(1);

  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans">`);
  out.push(`<rect width="${W}" height="${H}" rx="12" fill="${C.surface}"/>`);

  // Horizontal gridlines and price labels.
  for (let v = lo; v <= hi + 0.5; v += step) {
    out.push(`<line x1="${PAD.left}" x2="${PAD.left + pw}" y1="${f(y(v))}" y2="${f(y(v))}" stroke="${C.grid}" stroke-width="1"/>`);
    out.push(`<text x="${PAD.left - 12}" y="${f(y(v) + 7)}" text-anchor="end" font-size="19" fill="${C.muted}">${esc(axisMoney(v))}</text>`);
  }

  // Normal range band (25th to 75th percentile of hours).
  const bandTop = y(trend.p75!);
  const bandBottom = y(trend.p25!);
  out.push(`<rect x="${PAD.left}" y="${f(bandTop)}" width="${pw}" height="${f(Math.max(2, bandBottom - bandTop))}" fill="${C.band}" fill-opacity="0.14"/>`);

  // Date labels along the bottom.
  const withHour = t1 - t0 < 5 * 86_400_000;
  const nLabels = withHour ? 3 : 4;
  for (let i = 0; i < nLabels; i++) {
    const t = t0 + ((t1 - t0) * i) / (nLabels - 1);
    const anchor = i === 0 ? "start" : i === nLabels - 1 ? "end" : "middle";
    out.push(`<text x="${f(x(t))}" y="${H - PAD.bottom + 32}" text-anchor="${anchor}" font-size="19" fill="${C.muted}">${esc(dateLabel(new Date(t), timeZone, withHour))}</text>`);
  }

  // Median reference line, named at its end.
  const my = y(trend.median);
  out.push(`<line x1="${PAD.left}" x2="${PAD.left + pw}" y1="${f(my)}" y2="${f(my)}" stroke="${C.muted}" stroke-width="1.5" stroke-dasharray="6 4"/>`);

  // Usual floor and ceiling (support and resistance), labelled inside the plot on the left.
  for (const [v, label, color, dy] of [
    [support, "floor", C.good, 20],
    [resistance, "ceiling", C.bad, -8],
  ] as const) {
    if (v === null) continue;
    const ly = y(v);
    out.push(`<line x1="${PAD.left}" x2="${PAD.left + pw}" y1="${f(ly)}" y2="${f(ly)}" stroke="${color}" stroke-opacity="0.8" stroke-width="1.5" stroke-dasharray="2 4"/>`);
    out.push(`<text x="${PAD.left + 8}" y="${f(ly + dy)}" font-size="15" fill="${color}">${label}</text>`);
  }

  // Hourly lowest price as a faint line, its rolling median (6h, or 12h over a week) bold
  // on top so one odd listing does not hide the trend. A gap over 3 hours breaks both.
  const smooth = rollingMedian(pts, t1 - t0 > 7 * 86_400_000 ? 12 : 6);
  const path = (vals: (i: number) => number) => {
    let d = "";
    let prev = -Infinity;
    pts.forEach((p, i) => {
      const t = p.observedAt.getTime();
      d += `${t - prev > 3 * 3_600_000 ? "M" : "L"}${f(x(t))},${f(y(vals(i)))}`;
      prev = t;
    });
    return d;
  };
  out.push(`<path d="${path((i) => pts[i]!.minUnitPrice)}" fill="none" stroke="${C.line}" stroke-opacity="0.35" stroke-width="1.5" stroke-linejoin="round"/>`);
  out.push(`<path d="${path((i) => smooth[i]!)}" fill="none" stroke="${C.line}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`);

  // Right-side labels, "now" and "normal", each a caption over a value, placed at
  // their prices and pushed apart when they would overlap.
  const cur = trend.current;
  const lx = PAD.left + pw + 14;
  const GAP = 50;
  const minY = PAD.top + 24;
  const maxY = H - PAD.bottom + 6;
  let normalY = my + 7;
  let nowY = cur !== null ? y(cur) + 7 : null;
  if (nowY !== null && Math.abs(nowY - normalY) < GAP) {
    const mid = (nowY + normalY) / 2;
    const nowAbove = nowY < normalY || (nowY === normalY && trend.verdict.includes("pricey"));
    nowY = mid + (nowAbove ? -GAP / 2 : GAP / 2);
    normalY = mid + (nowAbove ? GAP / 2 : -GAP / 2);
    const shift = Math.max(0, minY - Math.min(nowY, normalY)) - Math.max(0, Math.max(nowY, normalY) - maxY);
    nowY += shift;
    normalY += shift;
  }
  normalY = Math.min(maxY, Math.max(minY, normalY));
  if (cur !== null && nowY !== null) {
    nowY = Math.min(maxY, Math.max(minY, nowY));
    const dot = VERDICT_COLOR[trend.verdict];
    out.push(`<circle cx="${f(x(t1))}" cy="${f(y(cur))}" r="7" fill="${dot}" stroke="${C.surface}" stroke-width="2"/>`);
    out.push(`<circle cx="${lx + 6}" cy="${f(nowY - 22)}" r="6" fill="${dot}"/>`);
    out.push(`<text x="${lx + 18}" y="${f(nowY - 16)}" font-size="17" fill="${C.muted}">now</text>`);
    out.push(`<text x="${lx}" y="${f(nowY + 6)}" font-size="20" font-weight="bold" fill="${C.text}">${esc(axisMoney(cur))}</text>`);
  }
  out.push(`<line x1="${lx}" x2="${lx + 14}" y1="${f(normalY - 22)}" y2="${f(normalY - 22)}" stroke="${C.muted}" stroke-width="1.5" stroke-dasharray="4 3"/>`);
  out.push(`<text x="${lx + 18}" y="${f(normalY - 16)}" font-size="17" fill="${C.muted}">normal</text>`);
  out.push(`<text x="${lx}" y="${f(normalY + 6)}" font-size="20" fill="${C.text}">${esc(axisMoney(trend.median))}</text>`);

  if (opts.credit) out.push(`<text x="${W - 14}" y="${H - 12}" text-anchor="end" font-size="14" fill="${C.muted}">${esc(opts.credit)}</text>`);
  out.push(`</svg>`);
  return out.join("");
}

let fontFiles: string[] | null = null;
export function fonts(): string[] {
  if (!fontFiles) {
    const require = createRequire(import.meta.url);
    const dir = path.join(path.dirname(require.resolve("dejavu-fonts-ttf/package.json")), "ttf");
    fontFiles = [path.join(dir, "DejaVuSans.ttf"), path.join(dir, "DejaVuSans-Bold.ttf")];
  }
  return fontFiles;
}

/**
 * The chart as a PNG, or null when there is too little history or the renderer
 * is unavailable (the text trend line in the reply still works then).
 */
export async function trendPng(trend: PriceTrend, opts: ChartOptions = {}): Promise<Buffer | null> {
  const svg = trendSvg(trend, opts);
  if (!svg) return null;
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    const r = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: fonts(), defaultFontFamily: "DejaVu Sans" }, fitTo: { mode: "width", value: W } });
    return Buffer.from(r.render().asPng());
  } catch {
    return null;
  }
}
