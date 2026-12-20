import { hourLabel, weekdayName, type PriceTiming, type TimingPattern, type TimingSlot } from "@fgl/engine";
import { esc, fonts } from "./chart";

/**
 * Best-times chart for /timing: typical price by hour of day (top) and by
 * weekday (bottom) against the item's normal price. Bars below the line are
 * cheaper than normal (blue), above it pricier (red); the buy and list windows
 * are bracketed and named, so the colors never carry the meaning alone.
 */

const W = 800;
const H = 500;
const PAD = { left: 74, right: 24 };

// Same dark surface and blue / red as the /price chart; a blue ↔ red diverging pair.
const C = {
  surface: "#1e1f22",
  grid: "#34363c",
  text: "#efefef",
  muted: "#9c9c9c",
  cheaper: "#338ced",
  pricier: "#eb6263",
  empty: "#383838",
};

/** "+8%", "−5%", "0%". */
const pctLabel = (bps: number) => (Math.round(bps / 100) === 0 ? "0%" : `${bps > 0 ? "+" : "−"}${Math.abs(Math.round(bps / 100))}%`);

interface Panel {
  top: number;
  height: number;
  title: string;
  slots: TimingSlot[] | null;
  pattern: TimingPattern | null;
  label: (key: number) => string;
  /** Show the x label under this slot. */
  showLabel: (key: number) => boolean;
  empty: string;
}

function panel(out: string[], p: Panel, scale: number): void {
  const pw = W - PAD.left - PAD.right;
  out.push(`<text x="${PAD.left}" y="${p.top}" font-size="19" font-weight="bold" fill="${C.text}">${esc(p.title)}</text>`);
  const top = p.top + 22; // room for window labels
  const plotH = p.height - 22 - 30;
  const mid = top + plotH / 2;
  const f = (n: number) => n.toFixed(1);
  if (!p.slots) {
    out.push(`<rect x="${PAD.left}" y="${top}" width="${pw}" height="${plotH}" rx="8" fill="${C.empty}" fill-opacity="0.5"/>`);
    out.push(`<text x="${PAD.left + pw / 2}" y="${f(mid + 7)}" text-anchor="middle" font-size="18" fill="${C.muted}">${esc(p.empty)}</text>`);
    return;
  }
  const n = p.slots.length;
  const slotW = pw / n;
  const barW = Math.max(4, slotW - 4); // 2px surface gap each side
  const y = (bps: number) => mid - (Math.max(-scale, Math.min(scale, bps)) / scale) * (plotH / 2);

  // Gridlines at ±scale and the "normal" baseline.
  for (const v of [scale, -scale]) {
    out.push(`<line x1="${PAD.left}" x2="${PAD.left + pw}" y1="${f(y(v))}" y2="${f(y(v))}" stroke="${C.grid}" stroke-width="1"/>`);
    out.push(`<text x="${PAD.left - 10}" y="${f(y(v) + 6)}" text-anchor="end" font-size="16" fill="${C.muted}">${pctLabel(v)}</text>`);
  }
  out.push(`<text x="${PAD.left - 10}" y="${f(mid + 6)}" text-anchor="end" font-size="16" fill="${C.muted}">normal</text>`);

  // Buy / list windows: a faint column behind the bars and a name above.
  const windows = [
    { w: p.pattern?.buy, name: "BUY", color: C.cheaper },
    { w: p.pattern?.sell, name: "LIST", color: C.pricier },
  ];
  for (const { w, name, color } of windows) {
    if (!w) continue;
    const segments: [number, number][] = w.start + w.length <= n ? [[w.start, w.length]] : [[w.start, n - w.start], [0, w.start + w.length - n]];
    for (const [s, len] of segments) {
      out.push(`<rect x="${f(PAD.left + s * slotW)}" y="${top}" width="${f(len * slotW)}" height="${plotH}" rx="6" fill="${color}" fill-opacity="0.12"/>`);
    }
    const [s, len] = segments[0]!;
    out.push(`<text x="${f(PAD.left + (s + len / 2) * slotW)}" y="${top - 4}" text-anchor="middle" font-size="15" font-weight="bold" fill="${C.text}">${name}</text>`);
  }

  for (const slot of p.slots) {
    const x = PAD.left + slot.key * slotW + (slotW - barW) / 2;
    if (slot.vsNormalBps !== null) {
      const v = slot.vsNormalBps;
      const y0 = y(0);
      const y1 = y(v);
      const h = Math.max(2, Math.abs(y1 - y0));
      const color = v < 0 ? C.cheaper : C.pricier;
      // Square at the baseline, 4px rounded at the data end.
      const r = Math.min(4, h / 2, barW / 2);
      const yTop = v < 0 ? y0 : y0 - h;
      const d =
        v < 0
          ? `M${f(x)},${f(yTop)}h${f(barW)}v${f(h - r)}a${r},${r} 0 0 1 ${-r},${r}h${f(-(barW - 2 * r))}a${r},${r} 0 0 1 ${-r},${-r}z`
          : `M${f(x)},${f(yTop + h)}v${f(-(h - r))}a${r},${r} 0 0 1 ${r},${-r}h${f(barW - 2 * r)}a${r},${r} 0 0 1 ${r},${r}v${f(h - r)}z`;
      out.push(`<path d="${d}" fill="${color}"/>`);
    }
    if (p.showLabel(slot.key)) {
      out.push(`<text x="${f(x + barW / 2)}" y="${f(top + plotH + 24)}" text-anchor="middle" font-size="16" fill="${C.muted}">${esc(p.label(slot.key))}</text>`);
    }
  }
  out.push(`<line x1="${PAD.left}" x2="${PAD.left + pw}" y1="${f(mid)}" y2="${f(mid)}" stroke="${C.muted}" stroke-width="1.5"/>`);
}

/** Round the scale up to a whole 5% so the gridlines read "+10%" and "−10%". */
function scaleFor(timing: PriceTiming): number {
  const vals = [...(timing.hours ?? []), ...(timing.weekdays ?? [])].map((s) => Math.abs(s.vsNormalBps ?? 0));
  return Math.max(500, Math.ceil(Math.max(0, ...vals) / 500) * 500);
}

/** The chart as an SVG document (also used by tests). Null before there is any hour pattern to draw. */
export function timingSvg(timing: PriceTiming, opts: { credit?: string } = {}): string | null {
  if (!timing.hours) return null;
  const scale = scaleFor(timing);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="DejaVu Sans">`);
  out.push(`<rect width="${W}" height="${H}" rx="12" fill="${C.surface}"/>`);
  panel(
    out,
    {
      top: 34,
      height: 230,
      title: "By hour (your time)",
      slots: timing.hours,
      pattern: timing.hourly,
      label: (h) => hourLabel(h).replace(" AM", "a").replace(" PM", "p"),
      showLabel: (h) => h % 3 === 0,
      empty: "",
    },
    scale,
  );
  panel(
    out,
    {
      top: 306,
      height: 180,
      title: "By day of week",
      slots: timing.weekdays,
      pattern: timing.weekly,
      label: (d) => weekdayName(d, true),
      showLabel: () => true,
      empty: "Needs two weeks of prices",
    },
    scale,
  );
  if (opts.credit) out.push(`<text x="${W - 14}" y="${H - 10}" text-anchor="end" font-size="14" fill="${C.muted}">${esc(opts.credit)}</text>`);
  out.push(`</svg>`);
  return out.join("");
}

/** The chart as a PNG, or null without enough history or when the renderer is unavailable. */
export async function timingPng(timing: PriceTiming, opts: { credit?: string } = {}): Promise<Buffer | null> {
  const svg = timingSvg(timing, opts);
  if (!svg) return null;
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    const r = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: fonts(), defaultFontFamily: "DejaVu Sans" }, fitTo: { mode: "width", value: W } });
    return Buffer.from(r.render().asPng());
  } catch {
    return null;
  }
}
