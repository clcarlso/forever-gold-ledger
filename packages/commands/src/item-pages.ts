import type { Indicators, RsiZone } from "@fgl/engine";
import { CARD, TONE_COLOR, WIDE_W, chipHeight, chipRow, coinText, fit, fitSize, frame, iconTile, line, money, moneySpans, span, status, statusDot, text, textWidth, wrap, type ChipItem, type Tone } from "./card";

/**
 * The drill-down pages behind /price, one wide picture each, like a stock app:
 * 📈 chart (candles, averages, bands, supply), 📊 signals (a buy/sell meter,
 * RSI and where the price sits), 📚 depth (the order book as a depth chart)
 * and 🧮 trade plan (buy, list, the AH cut and what is left).
 *
 * Wide (1200 px) with big type, so Discord shows them large.
 */

const W = WIDE_W;
const L = 44;
const R = W - 44;
const S = 1.6;
const FOOT = 24;
const f = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export interface PageHeader {
  name: string;
  icon: string | null;
  /** "Chart", "Signals"... */
  tab: string;
  price: number | null;
  footer: string;
}

/** Height of the header on every page (cut off when pages sit on the /price board). */
export const PAGE_HEADER_H = 140;

/** Header shared by every page: icon, name, tab name, current price. Returns the y below it. */
function header(body: string[], h: PageHeader, accent: string): number {
  body.push(iconTile(L, 30, 88, h.icon, h.name, accent));
  const ns = fitSize(h.name, R - L - 108 - 300, 42, 30, true);
  body.push(text(L + 108, 74, fit(h.name, R - L - 108 - 300, ns, true), { size: ns, bold: true }));
  body.push(text(L + 108, 112, h.tab.toUpperCase(), { size: 28, bold: true, fill: accent }));
  if (h.price !== null) {
    body.push(text(R, 62, "lowest now", { size: 26, fill: CARD.muted, anchor: "end" }));
    body.push(money(R, 112, h.price, { size: 48, bold: true, anchor: "end" }));
  }
  return PAGE_HEADER_H;
}

function pct(bps: number | null, sign = true): string {
  if (bps === null) return "—";
  const p = Math.abs(bps) / 100;
  const s = p >= 10 ? Math.round(p).toLocaleString("en-US") : p.toFixed(1);
  return `${sign ? (bps > 0 ? "▲ " : bps < 0 ? "▼ " : "") : ""}${s}%`;
}
const upDown = (bps: number | null) => (bps === null || Math.abs(bps) < 50 ? CARD.muted : bps > 0 ? CARD.green : CARD.red);

/** Nice round values between lo and hi for gridlines. */
function axis(lo: number, hi: number, ticks = 4): number[] {
  const range = Math.max(1, hi - lo);
  const raw = range / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Math.round(v));
  return out;
}

// ---------------------------------------------------------------------------
// 📈 Chart
// ---------------------------------------------------------------------------

export interface ChartPageData extends PageHeader {
  ind: Indicators;
  floor: number | null;
  ceiling: number | null;
  /** Estimated units sold per day, oldest first (null = no data that day). */
  soldDaily: (number | null)[];
  timeZone: string;
}

export function chartPageSvg(d: ChartPageData): string {
  const body: string[] = [];
  let y = header(body, d, CARD.blue);
  const { ind } = d;
  const sold = [...d.soldDaily].reverse().find((v) => v !== null && v !== undefined) ?? null;
  body.push(
    chipRow(L, y, R - L, [
      { caption: "24 hours", value: pct(ind.change.d1), valueFill: upDown(ind.change.d1) },
      { caption: "7 days", value: pct(ind.change.d7), valueFill: upDown(ind.change.d7) },
      { caption: "30 days", value: pct(ind.change.d30), valueFill: upDown(ind.change.d30) },
      { caption: "trend", value: ind.trend === "up" ? "▲ Up" : ind.trend === "down" ? "▼ Down" : ind.trend === "flat" ? "▶ Flat" : "—", valueFill: ind.trend === "up" ? CARD.green : ind.trend === "down" ? CARD.red : CARD.muted },
      { caption: "sold / day", value: sold === null ? "counting" : `~${compact(sold)}` },
    ], S),
  );
  y += chipHeight(S) + 30;

  // Candles with the normal band, averages, floor and ceiling; supply bars along the bottom.
  const cs = ind.candles.slice(-40);
  const off = ind.candles.length - cs.length;
  const plot = { x: L, y, w: R - L - 130, h: 330 };
  const vals = cs.flatMap((c) => [c.high, c.low]);
  const bandVals = ind.bands.slice(off).flatMap((b) => (b.upper !== null ? [b.upper, b.lower!] : []));
  const extra = [d.floor, d.ceiling].filter((v): v is number => v !== null);
  // Clip rare spikes so one odd listing doesn't flatten the chart.
  const sorted = [...vals].sort((a, b) => a - b);
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))]!;
  let lo = Math.min(q(0.02), ...bandVals, ...extra);
  let hi = Math.max(q(0.98), ...bandVals, ...extra);
  if (hi === lo) {
    hi += 1;
    lo = Math.max(0, lo - 1);
  }
  const pad = (hi - lo) * 0.06;
  lo = Math.max(0, lo - pad);
  hi += pad;
  const py = (v: number) => plot.y + plot.h - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * plot.h;
  const slot = plot.w / Math.max(1, cs.length);
  const px = (i: number) => plot.x + slot * (i + 0.5);
  for (const v of axis(lo, hi)) {
    body.push(`<line x1="${plot.x}" x2="${plot.x + plot.w}" y1="${f(py(v))}" y2="${f(py(v))}" stroke="${CARD.line}" stroke-width="1.5"/>`);
    body.push(text(R, py(v) + 10, coinText(v), { size: 26, fill: CARD.muted, anchor: "end" }));
  }
  // Supply (units listed) as faint bars behind the candles' bottom fifth.
  const supMax = Math.max(1, ...cs.map((c) => c.supply));
  cs.forEach((c, i) => {
    const h = (c.supply / supMax) * plot.h * 0.2;
    body.push(`<rect x="${f(px(i) - slot * 0.35)}" y="${f(plot.y + plot.h - h)}" width="${f(slot * 0.7)}" height="${f(h)}" fill="${CARD.muted}" fill-opacity="0.18"/>`);
  });
  const bands = ind.bands.slice(off);
  const up = bands.map((b, i) => (b.upper !== null ? `${f(px(i))},${f(py(b.upper))}` : null)).filter(Boolean);
  const dn = bands.map((b, i) => (b.lower !== null ? `${f(px(i))},${f(py(b.lower))}` : null)).filter(Boolean).reverse();
  if (up.length >= 2) body.push(`<path d="M${up.join("L")}L${dn.join("L")}Z" fill="${CARD.blue}" fill-opacity="0.13"/>`);
  for (const [v, color, label] of [
    [d.ceiling, CARD.red, "ceiling"],
    [d.floor, CARD.green, "floor"],
  ] as const) {
    if (v === null) continue;
    body.push(`<line x1="${plot.x}" x2="${plot.x + plot.w}" y1="${f(py(v))}" y2="${f(py(v))}" stroke="${color}" stroke-width="3" stroke-dasharray="3 8" stroke-linecap="round"/>`);
    body.push(text(plot.x + plot.w - 6, py(v) - 10, label, { size: 24, bold: true, fill: color, anchor: "end" }));
  }
  cs.forEach((c, i) => {
    const color = c.close >= c.open ? CARD.green : CARD.red;
    const bw = Math.max(4, Math.min(20, slot * 0.6));
    body.push(`<line x1="${f(px(i))}" x2="${f(px(i))}" y1="${f(py(c.high))}" y2="${f(py(c.low))}" stroke="${color}" stroke-width="2.5"/>`);
    const top = py(Math.max(c.open, c.close));
    body.push(`<rect x="${f(px(i) - bw / 2)}" y="${f(top)}" width="${f(bw)}" height="${f(Math.max(3, py(Math.min(c.open, c.close)) - top))}" fill="${color}" rx="2"/>`);
  });
  for (const [series, color] of [
    [ind.maShort.slice(off), CARD.yellow],
    [ind.maLong.slice(off), "#b48cf2"],
  ] as const) {
    const pts = series.map((v, i) => (v !== null ? `${f(px(i))},${f(py(v))}` : null)).filter(Boolean);
    if (pts.length >= 2) body.push(`<path d="M${pts.join("L")}" fill="none" stroke="${color}" stroke-width="4" stroke-linejoin="round"/>`);
  }
  y += plot.h + 44;
  // Legend.
  const hrs = (n: number) => (n * ind.periodHours >= 24 ? `${(n * ind.periodHours) / 24}d` : `${n * ind.periodHours}h`);
  const legend: [string, string][] = [
    [CARD.yellow, `avg ${hrs(4)}`],
    ["#b48cf2", `avg ${hrs(12)}`],
    [CARD.blue, "normal band"],
    [CARD.muted, "listed"],
  ];
  let lx = L;
  for (const [c, label] of legend) {
    body.push(`<rect x="${lx}" y="${y - 16}" width="26" height="10" rx="5" fill="${c}"/>`);
    body.push(text(lx + 34, y, label, { size: 26, fill: CARD.muted }));
    lx += 34 + textWidth(label, 26) + 30;
  }
  body.push(text(R, y, `1 candle = ${ind.periodHours === 24 ? "1 day" : `${ind.periodHours} hours`}`, { size: 26, fill: CARD.muted, anchor: "end" }));
  return frame(y + 20, body, CARD.blue, d.footer, W, FOOT);
}

// ---------------------------------------------------------------------------
// 📊 Signals
// ---------------------------------------------------------------------------

export interface SignalsPageData extends PageHeader {
  ind: Indicators;
  /** -100 (sell) to +100 (buy), with its reasons. */
  meter: { score: number; reasons: { text: string; tone: Tone }[] };
  swing: { label: string; pct: number; tone: Tone } | null;
  signal: { label: string; tone: Tone; reason: string } | null;
}

const RSI_TEXT: Record<RsiZone, [string, Tone]> = {
  oversold: ["oversold, often bounces", "good"],
  low: ["leaning weak", "neutral"],
  neutral: ["balanced", "neutral"],
  high: ["leaning strong", "neutral"],
  overbought: ["overbought, often cools", "bad"],
};

/** A half-circle gauge from `lo` to `hi` with colored zones and a needle. */
function gauge(cx: number, cy: number, r: number, value: number, zones: { to: number; color: string }[], lo: number, hi: number): string {
  const ang = (v: number) => Math.PI * (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo));
  const pt = (v: number, rr: number) => [cx + rr * Math.cos(ang(v)), cy - rr * Math.sin(ang(v))] as const;
  const out: string[] = [];
  let from = lo;
  for (const z of zones) {
    const [x1, y1] = pt(from, r);
    const [x2, y2] = pt(z.to, r);
    out.push(`<path d="M${f(x1)},${f(y1)} A${r},${r} 0 0 1 ${f(x2)},${f(y2)}" fill="none" stroke="${z.color}" stroke-width="34"/>`);
    from = z.to;
  }
  const [nx, ny] = pt(value, r - 44);
  out.push(`<line x1="${cx}" y1="${cy}" x2="${f(nx)}" y2="${f(ny)}" stroke="${CARD.text}" stroke-width="8" stroke-linecap="round"/>`);
  out.push(`<circle cx="${cx}" cy="${cy}" r="15" fill="${CARD.text}"/>`);
  return out.join("");
}

/** One labelled range bar: caption on the left, a track with a marker, end labels under it. */
function rangeBar(x: number, y: number, w: number, caption: string, captionFill: string, left: string, right: string, pos: number, color: string): string {
  const out = [text(x, y, caption, { size: 28, bold: true, fill: captionFill })];
  const by = y + 18;
  out.push(`<rect x="${x}" y="${by}" width="${f(w)}" height="20" rx="10" fill="${CARD.raised}"/>`);
  out.push(`<rect x="${x}" y="${by}" width="${f(Math.max(20, w * pos))}" height="20" rx="10" fill="${color}" fill-opacity="0.35"/>`);
  out.push(`<circle cx="${f(x + w * pos)}" cy="${by + 10}" r="17" fill="${color}" stroke="${CARD.surface}" stroke-width="4"/>`);
  out.push(text(x, by + 56, left, { size: 24, fill: CARD.muted }));
  out.push(text(x + w, by + 56, right, { size: 24, fill: CARD.muted, anchor: "end" }));
  return out.join("");
}

export function signalsPageSvg(d: SignalsPageData): string {
  const body: string[] = [];
  let y = header(body, d, CARD.yellow);
  const { ind, meter } = d;

  // Left: the buy-o-meter and its verdict. Right: why.
  const word = meter.score >= 40 ? ["Strong buy", CARD.green] : meter.score >= 15 ? ["Buy", CARD.green] : meter.score > -15 ? ["Hold / wait", CARD.yellow] : meter.score > -40 ? ["Sell", CARD.red] : ["Strong sell", CARD.red];
  const cx = L + 210;
  const cy = y + 230;
  body.push(text(L, y + 30, "BUY-O-METER", { size: 28, bold: true, fill: CARD.muted }));
  body.push(
    gauge(cx, cy, 180, meter.score, [
      { to: -40, color: CARD.red },
      { to: -15, color: "#c96a4a" },
      { to: 15, color: CARD.yellow },
      { to: 40, color: "#7fcf62" },
      { to: 100, color: CARD.green },
    ], -100, 100),
  );
  body.push(text(cx - 180, cy + 42, "sell", { size: 26, fill: CARD.muted, anchor: "middle" }));
  body.push(text(cx + 180, cy + 42, "buy", { size: 26, fill: CARD.muted, anchor: "middle" }));
  body.push(text(cx, cy + 90, word[0]!, { size: 52, bold: true, fill: word[1], anchor: "middle" }));
  const rx = L + 480;
  let ry = y + 30;
  body.push(text(rx, ry, "WHY", { size: 28, bold: true, fill: CARD.muted }));
  for (const r of meter.reasons.slice(0, 6)) {
    for (const [i, l] of wrap(r.text, R - rx - 30, 30, 2).entries()) {
      ry += 44;
      if (i === 0) body.push(statusDot(rx + 10, ry - 10, 10, r.tone));
      body.push(text(rx + 32, ry, l, { size: 30 }));
    }
  }
  y = Math.max(cy + 110, ry + 20);

  // Three bars side by side: RSI, 30-day range, normal band.
  const bars: string[] = [];
  const bw = (R - L - 60) / 3;
  let bx = L;
  y += 30;
  if (ind.rsi !== null && ind.rsiZone) {
    const [desc, tone] = RSI_TEXT[ind.rsiZone];
    bars.push(rangeBar(bx, y, bw, `RSI ${Math.round(ind.rsi)}: ${desc}`.length > 26 ? `RSI ${Math.round(ind.rsi)}` : `RSI ${Math.round(ind.rsi)}: ${desc}`, TONE_COLOR[tone], "30 oversold", "70 over", ind.rsi / 100, TONE_COLOR[tone]));
    bx += bw + 30;
  }
  if (ind.high30 !== null && ind.low30 !== null && ind.high30 > ind.low30) {
    const now = d.price ?? ind.candles[ind.candles.length - 1]!.close;
    const pos = Math.min(1, Math.max(0, (now - ind.low30) / (ind.high30 - ind.low30)));
    bars.push(rangeBar(bx, y, bw, "30-DAY RANGE", CARD.muted, coinText(ind.low30), coinText(ind.high30), pos, pos < 0.35 ? CARD.green : pos > 0.75 ? CARD.red : CARD.yellow));
    bx += bw + 30;
  }
  if (ind.bandPosition !== null) {
    const p = ind.bandPosition;
    bars.push(rangeBar(bx, y, bw, "NORMAL BAND", CARD.muted, "cheap", "pricey", p, p < 0.25 ? CARD.green : p > 0.75 ? CARD.red : CARD.yellow));
  }
  body.push(...bars);
  if (bars.length) y += 100;

  const chips: ChipItem[] = [];
  if (d.signal) chips.push({ caption: "signal", value: d.signal.label.replace(/:.*$/, ""), valueFill: TONE_COLOR[d.signal.tone] });
  if (d.swing) chips.push({ caption: "swing / day", value: `${d.swing.label} ${d.swing.pct}%`, valueFill: TONE_COLOR[d.swing.tone] });
  if (ind.offHighBps !== null) chips.push({ caption: "off 30d high", value: pct(-ind.offHighBps), valueFill: upDown(-ind.offHighBps) });
  if (ind.supplyChange7dBps !== null) chips.push({ caption: "sellers 7d", value: pct(ind.supplyChange7dBps), valueFill: ind.supplyChange7dBps > 500 ? CARD.red : ind.supplyChange7dBps < -500 ? CARD.green : CARD.muted });
  if (chips.length) {
    y += 20;
    body.push(chipRow(L, y, R - L, chips, S));
    y += chipHeight(S);
  }
  return frame(y + 24, body, CARD.yellow, d.footer, W, FOOT);
}

// ---------------------------------------------------------------------------
// 📚 Depth
// ---------------------------------------------------------------------------

export interface DepthPageData extends PageHeader {
  levels: { price: number; quantity: number; wall: boolean }[];
  typical: number | null;
  /** Highest unit price paid when buying the chosen quantity. */
  yourLast: number | null;
  quantity: number;
  spread: { label: string; tone: Tone; gapBps: number; next: number | null } | null;
  competition: { label: string; tone: Tone; near: number; undercuts: number | null; ladder: boolean } | null;
  within5: number | null;
  totalUnits: number;
}

export function depthPageSvg(d: DepthPageData): string {
  const body: string[] = [];
  let y = header(body, d, CARD.green);
  if (!d.levels.length) {
    body.push(text(L, y + 60, "No listings stored for this item.", { size: 34, fill: CARD.muted }));
    return frame(y + 100, body, CARD.green, d.footer, W, FOOT);
  }
  const chips: ChipItem[] = [];
  if (d.spread) chips.push({ caption: "spread", value: d.spread.label, valueFill: TONE_COLOR[d.spread.tone] });
  if (d.competition) chips.push({ caption: "rivals", value: d.competition.label, valueFill: TONE_COLOR[d.competition.tone] });
  if (d.within5 !== null) chips.push({ caption: "within 5%", value: compact(d.within5) });
  if (d.competition?.undercuts != null) chips.push({ caption: "undercuts", value: String(d.competition.undercuts), valueFill: d.competition.undercuts ? CARD.yellow : CARD.muted });
  chips.push({ caption: "listed", value: compact(d.totalUnits) });
  body.push(chipRow(L, y, R - L, chips, S));
  y += chipHeight(S) + 30;

  // Depth chart: cumulative units (up) by price (right), out to 1.6× the cheapest or 14 levels.
  const cheapest = d.levels[0]!.price;
  const shown = d.levels.filter((l, i) => i < 14 && l.price <= cheapest * 1.6);
  const lastPrice = Math.max(shown[shown.length - 1]!.price, d.typical ?? 0, cheapest * 1.05);
  const plot = { x: L, y, w: R - L - 110, h: 330 };
  let cum = 0;
  const steps = shown.map((l) => ({ ...l, cum: (cum += l.quantity) }));
  const maxCum = Math.max(1, cum);
  const px = (p: number) => plot.x + ((p - cheapest) / Math.max(1, lastPrice - cheapest)) * plot.w;
  const py = (u: number) => plot.y + plot.h - (u / maxCum) * plot.h;
  let path = `M${f(px(cheapest))},${f(py(0))}`;
  let prev = 0;
  for (const s of steps) {
    path += `L${f(px(s.price))},${f(py(prev))}L${f(px(s.price))},${f(py(s.cum))}`;
    prev = s.cum;
  }
  path += `L${f(plot.x + plot.w)},${f(py(prev))}`;
  for (const u of axis(0, maxCum, 3)) {
    body.push(`<line x1="${plot.x}" x2="${plot.x + plot.w}" y1="${f(py(u))}" y2="${f(py(u))}" stroke="${CARD.line}" stroke-width="1.5"/>`);
    body.push(text(R, py(u) + 10, compact(u), { size: 26, fill: CARD.muted, anchor: "end" }));
  }
  body.push(`<path d="${path}L${f(plot.x + plot.w)},${f(py(0))}Z" fill="${CARD.green}" fill-opacity="0.18"/>`);
  body.push(`<path d="${path}" fill="none" stroke="${CARD.green}" stroke-width="5" stroke-linejoin="round"/>`);
  for (const s of steps.filter((s) => s.wall)) {
    body.push(`<rect x="${f(px(s.price) - 7)}" y="${f(py(s.cum))}" width="14" height="${f(py(s.cum - s.quantity) - py(s.cum))}" fill="${CARD.yellow}" rx="4"/>`);
    body.push(text(px(s.price) + 16, py(s.cum) + 30, `wall ${compact(s.quantity)} at ${coinText(s.price)}`, { size: 28, bold: true, fill: CARD.yellow }));
  }
  const vline = (p: number, color: string, label: string, row: number) => {
    const x = Math.min(plot.x + plot.w, px(p));
    body.push(`<line x1="${f(x)}" x2="${f(x)}" y1="${plot.y}" y2="${plot.y + plot.h}" stroke="${color}" stroke-width="3" stroke-dasharray="8 6"/>`);
    const w = textWidth(label, 26, true);
    body.push(text(x + 10 + w > plot.x + plot.w ? x - 10 : x + 10, plot.y + 28 + row * 36, label, { size: 26, bold: true, fill: color, anchor: x + 10 + w > plot.x + plot.w ? "end" : "start" }));
  };
  if (d.typical !== null && d.typical > cheapest) vline(d.typical, CARD.text, `typical ${coinText(d.typical)}`, 0);
  if (d.yourLast !== null && d.quantity > 1 && d.yourLast > cheapest) vline(d.yourLast, CARD.blue, `your ${d.quantity} end here`, 1);
  y = plot.y + plot.h + 40;
  body.push(text(L, y, coinText(cheapest), { size: 26, fill: CARD.muted }));
  body.push(text(plot.x + plot.w, y, coinText(lastPrice), { size: 26, fill: CARD.muted, anchor: "end" }));
  body.push(text(L + plot.w / 2, y, "price →     units for sale ↑", { size: 26, fill: CARD.muted, anchor: "middle" }));
  return frame(y + 20, body, CARD.green, d.footer, W, FOOT);
}

// ---------------------------------------------------------------------------
// 🧮 Trade plan
// ---------------------------------------------------------------------------

export interface PlanPageData extends PageHeader {
  quantity: number;
  /** What buying `quantity` now costs; null when nothing is listed. */
  cost: number | null;
  /** Suggested list price per unit. */
  listAt: number | null;
  cutBps: number;
  /** Expense allowance per unit (deposit, undercut losses). */
  allowance: number;
  /** Highest price per unit worth paying for the target return. */
  maxBuy: number | null;
  targetRoiBps: number;
  /** "~5h", "~2d" */
  sellsIn: string | null;
  holding: { quantity: number; averageCost: number; worth: number | null } | null;
}

export function planPageSvg(d: PlanPageData): string {
  const body: string[] = [];
  let y = header(body, d, CARD.gold);
  const q = d.quantity;
  if (d.cost !== null && d.listAt !== null && d.cost > 0) {
    const gross = d.listAt * q;
    const cut = Math.ceil((gross * d.cutBps) / 10_000);
    const allowance = d.allowance * q;
    const profit = gross - cut - allowance - d.cost;
    const roi = Math.round((profit / d.cost) * 10_000);
    const good = profit >= 0;
    body.push(line(L, y + 34, 28, span(`BUY ${q.toLocaleString("en-US")} NOW, RELIST AT `, { bold: true, fill: CARD.muted }) + moneySpans(d.listAt, 28, { bold: true }) + span(" EACH, YOU MAKE:", { bold: true, fill: CARD.muted })));
    body.push(money(L, y + 120, profit, { size: 80, bold: true, sign: true, numberFill: good ? CARD.green : CARD.red }));
    body.push(text(R, y + 120, `${roi >= 0 ? "+" : ""}${Math.round(roi / 100)}% return`, { size: 48, bold: true, fill: good ? CARD.green : CARD.red, anchor: "end" }));
    y += 150;
    // Where the sale money goes: cost | AH cut | fees | profit.
    const parts = [
      { label: "you pay", v: d.cost, color: CARD.blue },
      { label: `AH ${Math.round(d.cutBps / 100)}%`, v: cut, color: CARD.red },
      { label: "deposit & undercuts", v: allowance, color: CARD.yellow },
      { label: "you keep", v: Math.max(0, profit), color: CARD.green },
    ];
    const total = Math.max(gross, d.cost + cut + allowance);
    const w = R - L;
    let x = L;
    for (const p of parts) {
      const pw = (p.v / total) * w;
      if (pw <= 0) continue;
      body.push(`<rect x="${f(x)}" y="${y}" width="${f(pw)}" height="56" fill="${p.color}" fill-opacity="0.85"/>`);
      x += pw;
    }
    body.push(`<rect x="${L}" y="${y}" width="${w}" height="56" rx="14" fill="none" stroke="${CARD.surface}" stroke-width="8"/>`);
    y += 56 + 46;
    // Legend flows left to right, each entry as wide as its text.
    let lx = L;
    for (const p of parts) {
      const w = 34 + textWidth(`${p.label} `, 26) + textWidth(coinText(p.v), 26, true) + 36;
      if (lx + w > R + 36 && lx > L) {
        lx = L;
        y += 40;
      }
      body.push(`<rect x="${f(lx)}" y="${y - 22}" width="24" height="24" rx="6" fill="${p.color}"/>`);
      body.push(line(lx + 34, y, 26, span(`${p.label} `, { fill: CARD.muted }) + moneySpans(p.v, 26, { bold: true })));
      lx += w;
    }
    y += 30;
    const breakEven = Math.ceil((d.cost / q + d.allowance) / (1 - d.cutBps / 10_000));
    body.push(
      chipRow(L, y, R - L, [
        { caption: "buy avg", moneyCopper: Math.round(d.cost / q) },
        { caption: "list at", moneyCopper: d.listAt },
        { caption: "break-even", moneyCopper: breakEven },
        ...(d.maxBuy !== null ? [{ caption: "your cap", moneyCopper: d.maxBuy, valueFill: d.cost / q <= d.maxBuy ? CARD.green : CARD.red }] : []),
        ...(d.sellsIn ? [{ caption: "sells in", value: d.sellsIn }] : []),
      ], S),
    );
    y += chipHeight(S);
    if (d.maxBuy !== null) {
      y += 54;
      const ok = d.cost / q <= d.maxBuy;
      body.push(statusDot(L + 14, y - 11, 14, ok ? "good" : "bad"));
      body.push(line(L + 40, y, 32, span(ok ? "Under your cap. " : "Over your cap. ", { bold: true, fill: ok ? CARD.green : CARD.red }) + span(`Pay at most `, { fill: CARD.muted }) + moneySpans(d.maxBuy, 32, { bold: true }) + span(` each for ${Math.round(d.targetRoiBps / 100)}% back.`, { fill: CARD.muted })));
    }
  } else {
    body.push(text(L, y + 60, "Nothing listed to buy right now.", { size: 34, fill: CARD.muted }));
    y += 80;
  }
  if (d.holding) {
    y += 40;
    const h = d.holding;
    const cost = h.averageCost * h.quantity;
    const ch = h.worth !== null && cost > 0 ? Math.round(((h.worth - cost) / cost) * 10_000) : null;
    body.push(
      chipRow(L, y, R - L, [
        { caption: "you hold", value: h.quantity.toLocaleString("en-US") },
        { caption: "your avg cost", moneyCopper: h.averageCost },
        ...(h.worth !== null ? [{ caption: "worth now", moneyCopper: h.worth }] : []),
        ...(ch !== null ? [{ caption: "if sold", value: pct(ch), valueFill: upDown(ch) }] : []),
      ], S),
    );
    y += chipHeight(S);
  }
  return frame(y + 24, body, CARD.gold, d.footer, W, FOOT);
}

function compact(n: number): string {
  if (n < 1000) return Math.round(n).toLocaleString("en-US");
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(n / 1000).toLocaleString("en-US")}k`;
}

export { status };

// ---------------------------------------------------------------------------
// Order book ladder: the cheapest price levels as bars, walls in yellow.
// ---------------------------------------------------------------------------

export interface BookPanelData {
  levels: { price: number; quantity: number; wall: boolean }[];
  /** Units listed above the levels shown. */
  more: number;
  within5: number | null;
  /** Your N units end at this price (null when nothing to buy). */
  yourLast: number | null;
  quantity: number;
  sellsIn: string | null;
  bestTimes: string | null;
  /** Depth read, drawn as chips above the ladder. */
  spread?: { label: string; tone: Tone } | null;
  competition?: { label: string; tone: Tone; undercuts: number | null } | null;
  totalUnits?: number;
  typical?: number | null;
  footer?: string;
}

const BOOK_ROWS = 10;

/** No header: the dashboard draws the section title. */
export function bookPanelSvg(d: BookPanelData): string {
  const body: string[] = [];
  let y = 40;
  const top: ChipItem[] = [];
  if (d.spread) top.push({ caption: "spread", value: d.spread.label, valueFill: TONE_COLOR[d.spread.tone] });
  if (d.competition) top.push({ caption: "rivals", value: d.competition.label, valueFill: TONE_COLOR[d.competition.tone] });
  if (d.competition?.undercuts != null) top.push({ caption: "undercuts", value: String(d.competition.undercuts), valueFill: d.competition.undercuts ? CARD.yellow : CARD.muted });
  if (d.typical != null) top.push({ caption: "typical", moneyCopper: d.typical });
  if (d.totalUnits) top.push({ caption: "listed", value: compact(d.totalUnits) });
  if (top.length) {
    body.push(chipRow(L, y - 10, R - L, top, S));
    y += chipHeight(S) + 10;
  }
  const rows = d.levels.slice(0, BOOK_ROWS);
  if (!rows.length) {
    body.push(text(W / 2, y + 120, "Nothing listed right now", { size: 34, fill: CARD.muted, anchor: "middle" }));
    y += 200;
  } else {
    const maxQ = Math.max(...rows.map((r) => r.quantity), 1);
    const priceW = 230;
    const barX = L + priceW + 20;
    const barW = R - barX - 190;
    const rowH = 54;
    let yoursDone = false;
    for (const r of rows) {
      const mine = d.yourLast !== null && !yoursDone && r.price <= d.yourLast;
      if (d.yourLast !== null && r.price >= d.yourLast) yoursDone = true;
      const color = r.wall ? CARD.yellow : mine ? CARD.blue : CARD.green;
      body.push(money(L, y + 36, r.price, { size: 34, bold: true }));
      body.push(`<rect x="${barX}" y="${y + 10}" width="${barW}" height="34" rx="10" fill="${CARD.raised}"/>`);
      body.push(`<rect x="${barX}" y="${y + 10}" width="${f(Math.max(12, (barW * r.quantity) / maxQ))}" height="34" rx="10" fill="${color}"${r.wall || mine ? "" : ` fill-opacity="0.75"`}/>`);
      body.push(text(R, y + 38, `${compact(r.quantity)}${r.wall ? " wall" : ""}`, { size: 32, bold: true, fill: r.wall ? CARD.yellow : CARD.text, anchor: "end" }));
      y += rowH;
    }
    y += 16;
    const notes = [
      d.more > 0 && `+${compact(d.more)} more above`,
      d.within5 !== null && `${compact(d.within5)} within 5% of cheapest`,
      d.yourLast !== null && `blue = your ${compact(d.quantity)}`,
    ].filter(Boolean) as string[];
    body.push(text(L, y + 26, notes.join("  ·  "), { size: 28, fill: CARD.muted }));
    y += 50;
  }
  const chips: ChipItem[] = [];
  if (d.sellsIn) chips.push({ caption: "yours sell in", value: d.sellsIn });
  if (d.bestTimes) chips.push({ caption: "best times", value: d.bestTimes.replace(/^usually /i, "") });
  if (chips.length) {
    body.push(chipRow(L, y + 10, R - L, chips, S));
    y += chipHeight(S) + 20;
  }
  return frame(y + 20, body, CARD.green, d.footer, W, FOOT);
}
