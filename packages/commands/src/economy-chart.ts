import type { EconomyReport } from "@fgl/engine";
import { esc, fonts } from "./chart";

/**
 * Economy chart for /economy: the Forever Commodity Index (top, 100 = first
 * day, dashed line at 100) and the economy health score 0-100 (bottom, with
 * its bands named down the right side). Two panels, one scale each, sharing
 * the date axis. Same dark surface and blue as the /price chart.
 */

const W = 800;
const H = 540;
const PAD = { left: 70, right: 104 };

const C = {
  surface: "#1e1f22",
  grid: "#34363c",
  text: "#efefef",
  muted: "#9c9c9c",
  index: "#338ced",
  health: "#0aac23",
  band: "#2a2c31",
};

const BANDS: { from: number; to: number; name: string }[] = [
  { from: 80, to: 100, name: "Booming" },
  { from: 60, to: 80, name: "Healthy" },
  { from: 40, to: 60, name: "Mixed" },
  { from: 20, to: 40, name: "Weak" },
  { from: 0, to: 20, name: "Stressed" },
];

const f = (n: number) => n.toFixed(1);

function dayLabel(key: string): string {
  const d = new Date(`${key}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/** A nice index axis around the data that always shows the 100 line. */
function indexScale(values: number[]): { lo: number; hi: number; step: number } {
  const lo0 = Math.min(100, ...values);
  const hi0 = Math.max(100, ...values);
  const span = Math.max(4, hi0 - lo0);
  const step = [1, 2, 5, 10, 20, 25, 50].find((s) => span / s <= 5) ?? 100;
  return { lo: Math.floor(lo0 / step) * step, hi: Math.ceil(hi0 / step) * step, step };
}

/** The chart as an SVG document (also used by tests). Null without at least two days. */
export function economySvg(report: EconomyReport, opts: { credit?: string } = {}): string | null {
  const days = report.days;
  if (days.length < 2) return null;
  const pw = W - PAD.left - PAD.right;
  const x = (i: number) => PAD.left + (i / (days.length - 1)) * pw;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans">`);
  out.push(`<rect width="${W}" height="${H}" rx="12" fill="${C.surface}"/>`);

  // --- Top: index -----------------------------------------------------------
  const top = 54;
  const th = 230;
  out.push(`<text x="${PAD.left}" y="32" font-size="19" font-weight="bold" fill="${C.text}">Forever Commodity Index</text>`);
  out.push(`<text x="${PAD.left + 290}" y="32" font-size="15" fill="${C.muted}">100 = ${esc(dayLabel(days[0]!.day))} prices</text>`);
  const vals = days.map((d) => d.index);
  const s = indexScale(vals);
  const y = (v: number) => top + th - ((v - s.lo) / (s.hi - s.lo)) * th;
  for (let v = s.lo; v <= s.hi + 1e-9; v += s.step) {
    if (v === 100) continue;
    out.push(`<line x1="${PAD.left}" x2="${PAD.left + pw}" y1="${f(y(v))}" y2="${f(y(v))}" stroke="${C.grid}" stroke-width="1"/>`);
    out.push(`<text x="${PAD.left - 10}" y="${f(y(v) + 5)}" text-anchor="end" font-size="15" fill="${C.muted}">${v}</text>`);
  }
  out.push(`<line x1="${PAD.left}" x2="${PAD.left + pw}" y1="${f(y(100))}" y2="${f(y(100))}" stroke="${C.muted}" stroke-width="1.5" stroke-dasharray="6 5"/>`);
  out.push(`<text x="${PAD.left - 10}" y="${f(y(100) + 5)}" text-anchor="end" font-size="15" fill="${C.text}">100</text>`);
  const line = vals.map((v, i) => `${i ? "L" : "M"}${f(x(i))},${f(y(v))}`).join("");
  out.push(`<path d="${line}" fill="none" stroke="${C.index}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`);
  const lastV = vals[vals.length - 1]!;
  out.push(`<circle cx="${f(x(days.length - 1))}" cy="${f(y(lastV))}" r="5" fill="${C.index}" stroke="${C.surface}" stroke-width="2"/>`);
  out.push(`<text x="${f(x(days.length - 1) + 12)}" y="${f(y(lastV) + 6)}" font-size="18" font-weight="bold" fill="${C.text}">${lastV.toFixed(1)}</text>`);

  // --- Bottom: health -------------------------------------------------------
  const btop = top + th + 70;
  const bh = 150;
  out.push(`<text x="${PAD.left}" y="${btop - 18}" font-size="19" font-weight="bold" fill="${C.text}">Economy health</text>`);
  const yh = (v: number) => btop + bh - (v / 100) * bh;
  BANDS.forEach((band, i) => {
    if (i % 2 === 0) out.push(`<rect x="${PAD.left}" y="${f(yh(band.to))}" width="${pw}" height="${f(yh(band.from) - yh(band.to))}" fill="${C.band}"/>`);
    out.push(`<text x="${PAD.left + pw + 10}" y="${f((yh(band.from) + yh(band.to)) / 2 + 5)}" font-size="14" fill="${C.muted}">${band.name}</text>`);
  });
  for (const v of [0, 50, 100]) out.push(`<text x="${PAD.left - 10}" y="${f(yh(v) + 5)}" text-anchor="end" font-size="15" fill="${C.muted}">${v}</text>`);
  const hp = days.map((d, i) => (d.health === null ? null : { x: x(i), y: yh(d.health) }));
  let d = "";
  let pen = false;
  for (const p of hp) {
    if (!p) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${f(p.x)},${f(p.y)}`;
    pen = true;
  }
  if (d) out.push(`<path d="${d}" fill="none" stroke="${C.health}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`);
  const lastH = [...hp].reverse().find((p) => p);
  const lastScore = [...days].reverse().find((x) => x.health !== null)?.health;
  if (lastH && lastScore != null) {
    out.push(`<circle cx="${f(lastH.x)}" cy="${f(lastH.y)}" r="5" fill="${C.health}" stroke="${C.surface}" stroke-width="2"/>`);
    out.push(`<text x="${f(lastH.x - 10)}" y="${f(lastH.y - 10)}" text-anchor="end" font-size="18" font-weight="bold" fill="${C.text}">${lastScore}</text>`);
  }

  // --- Shared date axis -----------------------------------------------------
  const ticks = Math.min(6, days.length);
  const shown = new Set<number>();
  for (let t = 0; t < ticks; t++) shown.add(Math.round((t / (ticks - 1)) * (days.length - 1)));
  for (const i of shown) {
    out.push(`<text x="${f(x(i))}" y="${f(btop + bh + 26)}" text-anchor="middle" font-size="15" fill="${C.muted}">${esc(dayLabel(days[i]!.day))}</text>`);
  }
  // Credit top right, clear of the date axis.
  if (opts.credit) out.push(`<text x="${W - 14}" y="32" text-anchor="end" font-size="14" fill="${C.muted}">${esc(opts.credit)}</text>`);
  out.push(`</svg>`);
  return out.join("");
}

/** The chart as a PNG, or null without enough days or when the renderer is unavailable. */
export async function economyPng(report: EconomyReport, opts: { credit?: string } = {}): Promise<Buffer | null> {
  const svg = economySvg(report, opts);
  if (!svg) return null;
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    const r = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: fonts(), defaultFontFamily: "DejaVu Sans" }, fitTo: { mode: "width", value: W } });
    return Buffer.from(r.render().asPng());
  } catch {
    return null;
  }
}
