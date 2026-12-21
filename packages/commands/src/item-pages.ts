import type { Candle, Indicators, RsiZone } from "@fgl/engine";
import { CARD, CARD_W, TONE_COLOR, chipRow, coinText, fit, frame, iconTile, line, money, moneySpans, span, status, statusDot, text, textWidth, wrap, type ChipItem, type Tone } from "./card";

/**
 * The drill-down pages behind /price, one picture each, like a stock app:
 * 📈 chart (candles, averages, bands, supply), 📊 signals (RSI gauge, band
 * position, momentum, a buy/sell meter), 📚 depth (the order book as a depth
 * chart) and 🧮 trade plan (buy, list, the AH cut and what is left).
 */

const L = 32;
const R = CARD_W - 32;
const f = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export interface PageHeader {
  name: string;
  icon: string | null;
  /** "Chart", "Signals"... */
  tab: string;
  price: number | null;
  footer: string;
}

/** Small header shared by every page: icon, name, tab name, current price. Returns the y below it. */
function header(body: string[], h: PageHeader, accent: string): number {
  body.push(iconTile(L, 24, 64, h.icon, h.name, accent));
  body.push(text(L + 80, 52, fit(h.name, R - L - 80 - 190, 28, true), { size: 28, bold: true }));
  body.push(text(L + 80, 82, h.tab.toUpperCase(), { size: 18, bold: true, fill: accent }));
  if (h.price !== null) {
    body.push(text(R, 46, "lowest now", { size: 17, fill: CARD.muted, anchor: "end" }));
    body.push(money(R, 80, h.price, { size: 30, bold: true, anchor: "end" }));
  }
  return 108;
}

function pct(bps: number | null, sign = true): string {
  if (bps === null) return "—";
  const p = Math.abs(bps) / 100;
  const s = p >= 10 ? Math.round(p).toLocaleString("en-US") : p.toFixed(1);
  return `${sign ? (bps > 0 ? "▲ " : bps < 0 ? "▼ " : "") : ""}${s}%`;
}
const upDown = (bps: number | null) => (bps === null || Math.abs(bps) < 50 ? CARD.muted : bps > 0 ? CARD.green : CARD.red);

/** Price axis: a nice step and its labels on the right edge of a plot. */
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
  // Change chips.
  y += 8;
  body.push(
    chipRow(L, y, R - L, [
      { caption: "24 hours", value: pct(ind.change.d1), valueFill: upDown(ind.change.d1) },
      { caption: "7 days", value: pct(ind.change.d7), valueFill: upDown(ind.change.d7) },
      { caption: "30 days", value: pct(ind.change.d30), valueFill: upDown(ind.change.d30) },
      { caption: "trend", value: ind.trend === "up" ? "▲ Up" : ind.trend === "down" ? "▼ Down" : ind.trend === "flat" ? "▶ Flat" : "—", valueFill: ind.trend === "up" ? CARD.green : ind.trend === "down" ? CARD.red : CARD.muted },
    ]),
  );
  y += 78 + 24;

  // Candles with bands, averages, floor and ceiling.
  const cs = ind.candles.slice(-40);
  const off = ind.candles.length - cs.length;
  const plot = { x: L, y, w: R - L - 92, h: 300 };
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
    body.push(`<line x1="${plot.x}" x2="${plot.x + plot.w}" y1="${f(py(v))}" y2="${f(py(v))}" stroke="${CARD.line}" stroke-width="1"/>`);
    body.push(text(R, py(v) + 7, coinText(v), { size: 18, fill: CARD.muted, anchor: "end" }));
  }
  // Bollinger band.
  const bands = ind.bands.slice(off);
  const up = bands.map((b, i) => (b.upper !== null ? `${f(px(i))},${f(py(b.upper))}` : null)).filter(Boolean);
  const dn = bands.map((b, i) => (b.lower !== null ? `${f(px(i))},${f(py(b.lower))}` : null)).filter(Boolean).reverse();
  if (up.length >= 2) body.push(`<path d="M${up.join("L")}L${dn.join("L")}Z" fill="${CARD.blue}" fill-opacity="0.12"/>`);
  for (const [v, color, label] of [
    [d.floor, CARD.green, "floor"],
    [d.ceiling, CARD.red, "ceiling"],
  ] as const) {
    if (v === null) continue;
    body.push(`<line x1="${plot.x}" x2="${plot.x + plot.w}" y1="${f(py(v))}" y2="${f(py(v))}" stroke="${color}" stroke-width="2" stroke-dasharray="2 6" stroke-linecap="round"/>`);
    body.push(text(plot.x + 6, py(v) - 6, label, { size: 16, bold: true, fill: color }));
  }
  // Candles: green when the period closed at or above its open.
  cs.forEach((c, i) => {
    const color = c.close >= c.open ? CARD.green : CARD.red;
    const bw = Math.max(3, Math.min(14, slot * 0.6));
    body.push(`<line x1="${f(px(i))}" x2="${f(px(i))}" y1="${f(py(c.high))}" y2="${f(py(c.low))}" stroke="${color}" stroke-width="2"/>`);
    const top = py(Math.max(c.open, c.close));
    body.push(`<rect x="${f(px(i) - bw / 2)}" y="${f(top)}" width="${f(bw)}" height="${f(Math.max(2, py(Math.min(c.open, c.close)) - top))}" fill="${color}" rx="1.5"/>`);
  });
  // Moving averages.
  for (const [series, color] of [
    [ind.maShort.slice(off), CARD.yellow],
    [ind.maLong.slice(off), "#b48cf2"],
  ] as const) {
    const pts = series.map((v, i) => (v !== null ? `${f(px(i))},${f(py(v))}` : null)).filter(Boolean);
    if (pts.length >= 2) body.push(`<path d="M${pts.join("L")}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round"/>`);
  }
  y += plot.h + 8;
  // Legend.
  const period = ind.periodHours === 24 ? "1 day" : `${ind.periodHours} hours`;
  const legend: [string, string][] = [
    [CARD.yellow, `avg ${4 * ind.periodHours >= 24 ? `${(4 * ind.periodHours) / 24}d` : `${4 * ind.periodHours}h`}`],
    ["#b48cf2", `avg ${(12 * ind.periodHours) / 24}d`],
    [CARD.blue, "normal band"],
  ];
  let lx = L;
  y += 24;
  for (const [c, label] of legend) {
    body.push(`<rect x="${lx}" y="${y - 12}" width="18" height="6" rx="3" fill="${c}"/>`);
    body.push(text(lx + 24, y, label, { size: 18, fill: CARD.muted }));
    lx += 24 + textWidth(label, 18) + 22;
  }
  body.push(text(R, y, `each candle = ${period}`, { size: 18, fill: CARD.muted, anchor: "end" }));

  // Supply bars (units listed) under the candles.
  y += 22;
  const supMax = Math.max(1, ...cs.map((c) => c.supply));
  const sh = 70;
  body.push(text(L, y + 18, "LISTED", { size: 16, bold: true, fill: CARD.muted }));
  cs.forEach((c, i) => {
    const h = (c.supply / supMax) * (sh - 24);
    body.push(`<rect x="${f(px(i) - Math.max(2, slot * 0.3))}" y="${f(y + sh - h)}" width="${f(Math.max(4, slot * 0.6))}" height="${f(Math.max(1, h))}" fill="${CARD.muted}" fill-opacity="0.5" rx="1.5"/>`);
  });
  body.push(text(R, y + sh - 2, compact(cs[cs.length - 1]?.supply ?? 0), { size: 18, fill: CARD.muted, anchor: "end" }));
  y += sh;

  // Sales per day (estimate).
  const sold = d.soldDaily.slice(-14);
  if (sold.some((v) => v !== null)) {
    y += 20;
    const soldMax = Math.max(1, ...sold.map((v) => v ?? 0));
    const w = (R - 92 - L) / sold.length;
    body.push(text(L, y + 18, "SOLD / DAY (EST.)", { size: 16, bold: true, fill: CARD.muted }));
    sold.forEach((v, i) => {
      if (v === null) return;
      const h = (v / soldMax) * (sh - 24);
      body.push(`<rect x="${f(L + w * i + w * 0.2)}" y="${f(y + sh - h)}" width="${f(w * 0.6)}" height="${f(Math.max(1, h))}" fill="${CARD.green}" fill-opacity="0.7" rx="2"/>`);
    });
    const last = [...sold].reverse().find((v) => v !== null);
    if (last !== undefined && last !== null) body.push(text(R, y + sh - 2, `~${compact(last)}`, { size: 18, fill: CARD.green, anchor: "end" }));
    y += sh;
  }
  return frame(y + 16, body, CARD.blue, d.footer);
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
  oversold: ["Oversold: sold off hard, often bounces", "good"],
  low: ["Leaning weak", "neutral"],
  neutral: ["Balanced", "neutral"],
  high: ["Leaning strong", "neutral"],
  overbought: ["Overbought: ran up fast, often cools", "bad"],
};

/** A half-circle gauge from `lo` to `hi` with colored zones and a needle. */
function gauge(cx: number, cy: number, r: number, value: number, zones: { to: number; color: string }[], lo = 0, hi = 100): string {
  const ang = (v: number) => Math.PI * (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo));
  const pt = (v: number, rr: number) => [cx + rr * Math.cos(ang(v)), cy - rr * Math.sin(ang(v))] as const;
  const out: string[] = [];
  let from = lo;
  for (const z of zones) {
    const [x1, y1] = pt(from, r);
    const [x2, y2] = pt(z.to, r);
    out.push(`<path d="M${f(x1)},${f(y1)} A${r},${r} 0 0 1 ${f(x2)},${f(y2)}" fill="none" stroke="${z.color}" stroke-width="22"/>`);
    from = z.to;
  }
  const [nx, ny] = pt(value, r - 30);
  out.push(`<line x1="${cx}" y1="${cy}" x2="${f(nx)}" y2="${f(ny)}" stroke="${CARD.text}" stroke-width="5" stroke-linecap="round"/>`);
  out.push(`<circle cx="${cx}" cy="${cy}" r="10" fill="${CARD.text}"/>`);
  return out.join("");
}

/** A horizontal range bar with a marker: lower label, upper label, the value's place between. */
function rangeBar(y: number, caption: string, left: string, right: string, pos: number, color: string): string {
  const x0 = L;
  const w = R - L;
  const out = [text(L, y, caption, { size: 18, bold: true, fill: CARD.muted })];
  const by = y + 16;
  out.push(`<rect x="${x0}" y="${by}" width="${w}" height="14" rx="7" fill="${CARD.raised}"/>`);
  out.push(`<rect x="${x0}" y="${by}" width="${f(Math.max(14, w * pos))}" height="14" rx="7" fill="${color}" fill-opacity="0.35"/>`);
  out.push(`<circle cx="${f(x0 + w * pos)}" cy="${by + 7}" r="12" fill="${color}" stroke="${CARD.surface}" stroke-width="3"/>`);
  out.push(text(x0, by + 44, left, { size: 18, fill: CARD.muted }));
  out.push(text(R, by + 44, right, { size: 18, fill: CARD.muted, anchor: "end" }));
  return out.join("");
}

export function signalsPageSvg(d: SignalsPageData): string {
  const body: string[] = [];
  let y = header(body, d, CARD.yellow);
  const { ind, meter } = d;

  // Buy / sell meter.
  y += 14;
  body.push(text(L, y + 18, "BUY-O-METER", { size: 18, bold: true, fill: CARD.muted }));
  const word = meter.score >= 40 ? ["Strong buy", CARD.green] : meter.score >= 15 ? ["Buy", CARD.green] : meter.score > -15 ? ["Hold / wait", CARD.yellow] : meter.score > -40 ? ["Sell", CARD.red] : ["Strong sell", CARD.red];
  const cx = L + 150;
  const cy = y + 170;
  body.push(
    gauge(cx, cy, 120, meter.score, [
      { to: -40, color: CARD.red },
      { to: -15, color: "#c96a4a" },
      { to: 15, color: CARD.yellow },
      { to: 40, color: "#7fcf62" },
      { to: 100, color: CARD.green },
    ], -100, 100),
  );
  body.push(text(cx - 120, cy + 30, "sell", { size: 18, fill: CARD.muted }));
  body.push(text(cx + 120, cy + 30, "buy", { size: 18, fill: CARD.muted, anchor: "end" }));
  // Verdict and reasons on the right.
  const rx = L + 310;
  body.push(text(rx, y + 64, word[0]!, { size: 36, bold: true, fill: word[1] }));
  let ry = y + 96;
  for (const r of meter.reasons.slice(0, 5)) {
    for (const [i, l] of wrap(r.text, R - rx - 24, 20, 2).entries()) {
      ry += 28;
      if (i === 0) body.push(statusDot(rx + 7, ry - 7, 6, r.tone));
      body.push(text(rx + 22, ry, l, { size: 20 }));
    }
  }
  y = Math.max(cy + 46, ry + 12);

  // RSI.
  if (ind.rsi !== null && ind.rsiZone) {
    y += 34;
    const [desc, tone] = RSI_TEXT[ind.rsiZone];
    body.push(text(L, y, `RSI ${Math.round(ind.rsi)}`, { size: 18, bold: true, fill: CARD.muted }));
    body.push(text(R, y, desc, { size: 20, bold: true, fill: TONE_COLOR[tone], anchor: "end" }));
    const by = y + 16;
    const w = R - L;
    body.push(`<rect x="${L}" y="${by}" width="${f(w * 0.3)}" height="16" rx="8" fill="${CARD.green}" fill-opacity="0.45"/>`);
    body.push(`<rect x="${f(L + w * 0.3)}" y="${by}" width="${f(w * 0.4)}" height="16" fill="${CARD.raised}"/>`);
    body.push(`<rect x="${f(L + w * 0.7)}" y="${by}" width="${f(w * 0.3)}" height="16" rx="8" fill="${CARD.red}" fill-opacity="0.45"/>`);
    body.push(`<circle cx="${f(L + (w * ind.rsi) / 100)}" cy="${by + 8}" r="12" fill="${TONE_COLOR[tone]}" stroke="${CARD.surface}" stroke-width="3"/>`);
    body.push(text(L, by + 44, "30 oversold", { size: 18, fill: CARD.muted }));
    body.push(text(R, by + 44, "overbought 70", { size: 18, fill: CARD.muted, anchor: "end" }));
    y = by + 50;
  }

  // Where the price is in its 30-day range and in its normal band.
  if (ind.high30 !== null && ind.low30 !== null && ind.high30 > ind.low30) {
    y += 40;
    const now = d.price ?? ind.candles[ind.candles.length - 1]!.close;
    const pos = (now - ind.low30) / (ind.high30 - ind.low30);
    body.push(rangeBar(y, "30-DAY RANGE", `low ${coinText(ind.low30)}`, `high ${coinText(ind.high30)}`, Math.min(1, Math.max(0, pos)), pos < 0.35 ? CARD.green : pos > 0.75 ? CARD.red : CARD.yellow));
    y += 66;
  }
  if (ind.bandPosition !== null) {
    y += 40;
    const p = ind.bandPosition;
    body.push(rangeBar(y, "NORMAL BAND (BOLLINGER)", "cheap edge", "pricey edge", p, p < 0.25 ? CARD.green : p > 0.75 ? CARD.red : CARD.yellow));
    y += 66;
  }

  // Chips: volatility, distance from high, supply change, signal.
  const chips: ChipItem[] = [];
  if (d.swing) chips.push({ caption: "swing / day", value: `${d.swing.label} ${d.swing.pct}%`, valueFill: TONE_COLOR[d.swing.tone] });
  if (ind.offHighBps !== null) chips.push({ caption: "off 30d high", value: pct(-ind.offHighBps), valueFill: upDown(-ind.offHighBps) });
  if (ind.supplyChange7dBps !== null) chips.push({ caption: "sellers 7d", value: pct(ind.supplyChange7dBps), valueFill: ind.supplyChange7dBps > 500 ? CARD.red : ind.supplyChange7dBps < -500 ? CARD.green : CARD.muted });
  if (chips.length) {
    y += 20;
    body.push(chipRow(L, y, R - L, chips));
    y += 78;
  }
  if (d.signal) {
    y += 44;
    body.push(status(L, y, d.signal.label, d.signal.tone, 24).svg);
    for (const l of wrap(d.signal.reason, R - L, 20, 2)) {
      y += 28;
      body.push(text(L, y, l, { size: 20, fill: CARD.muted }));
    }
  }
  return frame(y + 20, body, CARD.yellow, d.footer);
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
    body.push(text(L, y + 50, "No listings stored for this item.", { size: 24, fill: CARD.muted }));
    return frame(y + 80, body, CARD.green, d.footer);
  }
  // Depth chart: cumulative units (y) by price (x), out to 1.6× the cheapest or 14 levels.
  const cheapest = d.levels[0]!.price;
  const shown = d.levels.filter((l, i) => i < 14 && l.price <= cheapest * 1.6);
  const lastPrice = Math.max(shown[shown.length - 1]!.price, d.typical ?? 0, cheapest * 1.05);
  const plot = { x: L, y: y + 20, w: R - L - 80, h: 260 };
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
    body.push(`<line x1="${plot.x}" x2="${plot.x + plot.w}" y1="${f(py(u))}" y2="${f(py(u))}" stroke="${CARD.line}" stroke-width="1"/>`);
    body.push(text(R, py(u) + 7, compact(u), { size: 18, fill: CARD.muted, anchor: "end" }));
  }
  body.push(`<path d="${path}L${f(plot.x + plot.w)},${f(py(0))}Z" fill="${CARD.green}" fill-opacity="0.18"/>`);
  body.push(`<path d="${path}" fill="none" stroke="${CARD.green}" stroke-width="3.5" stroke-linejoin="round"/>`);
  for (const s of steps.filter((s) => s.wall)) {
    body.push(`<rect x="${f(px(s.price) - 5)}" y="${f(py(s.cum))}" width="10" height="${f(py(s.cum - s.quantity) - py(s.cum))}" fill="${CARD.yellow}" rx="3"/>`);
    body.push(text(px(s.price) + 10, py(s.cum) + 20, `wall ${compact(s.quantity)}`, { size: 18, bold: true, fill: CARD.yellow }));
  }
  const vline = (p: number, color: string, label: string, top: boolean) => {
    const x = Math.min(plot.x + plot.w, px(p));
    body.push(`<line x1="${f(x)}" x2="${f(x)}" y1="${plot.y}" y2="${plot.y + plot.h}" stroke="${color}" stroke-width="2" stroke-dasharray="6 5"/>`);
    body.push(text(Math.min(x + 6, plot.x + plot.w - textWidth(label, 17)), top ? plot.y + 16 : plot.y + 40, label, { size: 17, bold: true, fill: color }));
  };
  if (d.typical !== null && d.typical > cheapest) vline(d.typical, CARD.muted, `typical ${coinText(d.typical)}`, true);
  if (d.yourLast !== null && d.quantity > 1 && d.yourLast > cheapest) vline(d.yourLast, CARD.blue, `your ${d.quantity}`, false);
  y = plot.y + plot.h + 26;
  body.push(text(L, y, coinText(cheapest), { size: 18, fill: CARD.muted }));
  body.push(text(plot.x + plot.w, y, coinText(lastPrice), { size: 18, fill: CARD.muted, anchor: "end" }));
  body.push(text(L + plot.w / 2, y, "price →   units listed ↑", { size: 18, fill: CARD.muted, anchor: "middle" }));

  const chips: ChipItem[] = [];
  if (d.spread) chips.push({ caption: "spread", value: d.spread.label, valueFill: TONE_COLOR[d.spread.tone] });
  if (d.competition) chips.push({ caption: "rivals", value: d.competition.label, valueFill: TONE_COLOR[d.competition.tone] });
  if (d.within5 !== null) chips.push({ caption: "within 5%", value: compact(d.within5) });
  chips.push({ caption: "listed", value: compact(d.totalUnits) });
  y += 20;
  body.push(chipRow(L, y, R - L, chips));
  y += 78;
  const notes: { text: string; tone: Tone }[] = [];
  if (d.spread?.next) notes.push({ text: `Next price up after the cheapest: ${coinText(d.spread.next)}`, tone: "neutral" });
  if (d.competition?.undercuts) notes.push({ text: `${d.competition.undercuts} undercut${d.competition.undercuts === 1 ? "" : "s"} since the last scan${d.competition.ladder ? ", prices stepping down" : ""}`, tone: "watch" });
  const wall = steps.find((s) => s.wall);
  if (wall) notes.push({ text: `Wall of ${wall.quantity.toLocaleString("en-US")} at ${coinText(wall.price)}: you'd have to list under it`, tone: "watch" });
  for (const n of notes) {
    y += 34;
    body.push(statusDot(L + 7, y - 7, 6, n.tone));
    body.push(text(L + 22, y, fit(n.text, R - L - 22, 20), { size: 20 }));
  }
  return frame(y + 20, body, CARD.green, d.footer);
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
  /** "~5h", "~2 days" */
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
    // Big result.
    y += 20;
    body.push(text(L, y + 18, `IF YOU BUY ${q.toLocaleString("en-US")} AND LIST THEM`, { size: 18, bold: true, fill: CARD.muted }));
    body.push(money(L, y + 84, profit, { size: 56, bold: true, sign: true, numberFill: profit >= 0 ? CARD.green : CARD.red }));
    body.push(text(R, y + 84, `${roi >= 0 ? "+" : ""}${Math.round(roi / 100)}% return`, { size: 28, bold: true, fill: profit >= 0 ? CARD.green : CARD.red, anchor: "end" }));
    y += 116;
    // Where the sale money goes: cost | AH cut | allowance | profit.
    const parts = [
      { label: "you pay", v: d.cost, color: CARD.blue },
      { label: "AH cut", v: cut, color: CARD.red },
      { label: "fees/risk", v: allowance, color: CARD.yellow },
      { label: "profit", v: Math.max(0, profit), color: CARD.green },
    ];
    const total = Math.max(gross, d.cost + cut + allowance);
    const w = R - L;
    let x = L;
    const by = y + 8;
    for (const p of parts) {
      const pw = (p.v / total) * w;
      if (pw <= 0) continue;
      body.push(`<rect x="${f(x)}" y="${by}" width="${f(pw)}" height="40" fill="${p.color}" fill-opacity="0.85"/>`);
      x += pw;
    }
    body.push(`<rect x="${L}" y="${by}" width="${w}" height="40" rx="10" fill="none" stroke="${CARD.surface}" stroke-width="6"/>`);
    y = by + 40;
    // Legend under the bar, two per line.
    parts.forEach((p, i) => {
      const lx = L + (i % 2) * ((R - L) / 2);
      const ly = y + 34 + Math.floor(i / 2) * 32;
      body.push(`<rect x="${lx}" y="${ly - 15}" width="16" height="16" rx="4" fill="${p.color}"/>`);
      body.push(line(lx + 26, ly, 20, span(`${p.label} `, { fill: CARD.muted }) + moneySpans(p.v, 20, { bold: true })));
    });
    y += 34 + 32 + 16;
    // Buy / list / break-even chips.
    const breakEven = Math.ceil((d.cost / q + d.allowance) / (1 - d.cutBps / 10_000));
    y += 12;
    body.push(
      chipRow(L, y, R - L, [
        { caption: "buy avg", moneyCopper: Math.round(d.cost / q) },
        { caption: "list at", moneyCopper: d.listAt },
        { caption: "break-even", moneyCopper: breakEven },
        ...(d.sellsIn ? [{ caption: "sells in", value: d.sellsIn }] : []),
      ]),
    );
    y += 78;
    if (d.maxBuy !== null) {
      y += 40;
      const ok = d.cost / q <= d.maxBuy;
      body.push(statusDot(L + 9, y - 8, 9, ok ? "good" : "bad"));
      body.push(line(L + 28, y, 22, span(ok ? "Under your cap: " : "Over your cap: ", { bold: true, fill: ok ? CARD.green : CARD.red }) + span("pay at most ", { fill: CARD.muted }) + moneySpans(d.maxBuy, 22, { bold: true }) + span(` each for ${Math.round(d.targetRoiBps / 100)}% back`, { fill: CARD.muted })));
    }
  } else {
    y += 50;
    body.push(text(L, y, "Nothing listed to buy right now.", { size: 24, fill: CARD.muted }));
  }
  if (d.holding) {
    y += 46;
    const h = d.holding;
    const cost = h.averageCost * h.quantity;
    const change = h.worth !== null && cost > 0 ? Math.round(((h.worth - cost) / cost) * 10_000) : null;
    body.push(text(L, y, "YOUR POSITION", { size: 18, bold: true, fill: CARD.muted }));
    y += 14;
    body.push(
      chipRow(L, y, R - L, [
        { caption: "you hold", value: h.quantity.toLocaleString("en-US") },
        { caption: "avg cost", moneyCopper: h.averageCost },
        ...(h.worth !== null ? [{ caption: "worth now", moneyCopper: h.worth }] : []),
        ...(change !== null ? [{ caption: "if sold", value: pct(change), valueFill: upDown(change) }] : []),
      ]),
    );
    y += 78;
  }
  return frame(y + 20, body, CARD.gold, d.footer);
}

function compact(n: number): string {
  if (n < 1000) return Math.round(n).toLocaleString("en-US");
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(n / 1000).toLocaleString("en-US")}k`;
}

export type { Candle };
