import { CARD, TONE_COLOR, WIDE_W, change, chipHeight, chipRow, coinText, fit, fitSize, frame, iconTile, line, money, moneySpans, span, sparkline, status, statusDot, text, textWidth, type ChipItem, type Tone } from "./card";

/**
 * The pictures at the top of /price, /deals and /portfolio. Wide (1200 px) and
 * with big type: Discord shows a wide picture across the chat, while a tall one
 * is shrunk to fit its height and becomes hard to read. Each takes plain numbers
 * (copper) and returns an SVG document; card.ts rasterizes it.
 */

const W = WIDE_W;
const L = 44;
const R = W - 44;
/** Chips on wide cards are 1.6× the small ones. */
const S = 1.6;
const FOOT = 24;
const f = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

// ---------------------------------------------------------------------------
// /price
// ---------------------------------------------------------------------------

export interface PriceCardData {
  name: string;
  quantity: number;
  icon: string | null;
  /** "Cheap now", "Normal price", ... with its tone. */
  verdict: { label: string; tone: Tone };
  /** Lowest buyout per unit; null when nothing is listed. */
  lowest: number | null;
  /** Total to buy `quantity` (only shown when quantity > 1). */
  total: number | null;
  /** Normal (median) price. */
  normal: number | null;
  /** Price history to draw, oldest first (a smoothed hourly or daily series). */
  trend: number[];
  /** "30 days", "14 hours": what the trend covers. */
  trendSpan: string | null;
  change7dBps: number | null;
  soldPerDay: number | null;
  listed: number | null;
  footer: string;
  /** The market read. The picture draws the floor, ceiling, spread and rivals; the text under it says the rest. */
  read?: PriceRead;
}

export interface PriceRead {
  /** Why the verdict: "52% under the 2-day median; cheaper than 98% of hours." */
  reason: string | null;
  /** Buy or sell signal with its reason. */
  signal: { label: string; tone: Tone; reason: string } | null;
  /** Usual floor (support) and ceiling (resistance), drawn on the trend line. */
  floor: number | null;
  ceiling: number | null;
  swing: { label: string; tone: Tone; pct: number } | null;
  spread: { label: string; tone: Tone; gapBps: number } | null;
  competition: { label: string; tone: Tone; near: number } | null;
  /** How long your units take to sell: "~3h". */
  sellsIn: string | null;
  /** The cheapest price levels. */
  book: { price: number; quantity: number; wall: boolean }[];
  /** Units listed above the levels shown. */
  bookMore: number;
  /** Units within 5% of the cheapest. */
  within5: number | null;
  /** "cheapest 4–7 AM, priciest 7–10 PM" */
  bestTimes: string | null;
}

export function priceCardSvg(d: PriceCardData): string {
  const tone = TONE_COLOR[d.verdict.tone];
  const body: string[] = [];
  const mid = 600;
  // Left: icon, name, verdict, big price, normal price.
  body.push(iconTile(L, 40, 120, d.icon, d.name, tone));
  const nameX = L + 120 + 28;
  const title = d.quantity > 1 ? `${d.quantity.toLocaleString("en-US")} × ${d.name}` : d.name;
  const nameSize = fitSize(title, mid - nameX - 10, 46, 30, true);
  body.push(text(nameX, 98, fit(title, mid - nameX - 10, nameSize, true), { size: nameSize, bold: true }));
  body.push(status(nameX, 148, d.verdict.label, d.verdict.tone, 34).svg);
  if (d.lowest !== null) body.push(line(L, 290, 96, moneySpans(d.lowest, 96, { bold: true }) + span("  each", { size: 34, fill: CARD.muted })));
  else body.push(text(L, 280, "None listed", { size: 72, bold: true, fill: CARD.muted }));
  if (d.normal !== null) body.push(line(L, 350, 36, span("normal ", { fill: CARD.muted }) + moneySpans(d.normal, 36, { bold: true })));

  // Right: the trend line with floor and ceiling.
  const box = { x: mid + 20, y: 50, w: R - mid - 20, h: 270 };
  if (d.trend.length >= 2) {
    const levels = [
      ...(d.read?.floor != null ? [{ value: d.read.floor, color: CARD.green, label: `floor ${coinText(d.read.floor)}` }] : []),
      ...(d.read?.ceiling != null ? [{ value: d.read.ceiling, color: CARD.red, label: `ceiling ${coinText(d.read.ceiling)}` }] : []),
    ];
    body.push(sparkline(d.trend, box, { color: CARD.blue, reference: d.normal, endColor: tone, levels, s: 1.4 }));
    if (d.trendSpan) body.push(text(R, box.y + box.h + 36, `last ${d.trendSpan}`, { size: 26, fill: CARD.muted, anchor: "end" }));
  } else {
    body.push(`<rect x="${box.x}" y="${box.y + 60}" width="${box.w}" height="120" rx="20" fill="${CARD.raised}"/>`);
    body.push(text(box.x + box.w / 2, box.y + 132, "Trend line after 2 hourly prices", { size: 28, fill: CARD.muted, anchor: "middle" }));
  }

  // Bottom: up to five big numbers.
  const chips: ChipItem[] = [];
  if (d.quantity > 1 && d.total !== null) chips.push({ caption: `total ${d.quantity}`, moneyCopper: d.total });
  chips.push({ caption: "sold / day", value: d.soldPerDay === null ? "counting" : perDay(d.soldPerDay) });
  if (d.listed !== null) chips.push({ caption: "listed", value: compact(d.listed) });
  if (d.change7dBps !== null) {
    const p = Math.round(Math.abs(d.change7dBps) / 100);
    chips.push({ caption: "7 days", value: p < 1 ? "▶ 0%" : `${d.change7dBps > 0 ? "▲" : "▼"} ${p}%`, valueFill: p < 1 ? CARD.muted : d.change7dBps > 0 ? CARD.red : CARD.green });
  }
  if (d.read?.spread) chips.push({ caption: "spread", value: d.read.spread.label, valueFill: TONE_COLOR[d.read.spread.tone] });
  if (d.read?.competition) chips.push({ caption: "rivals", value: d.read.competition.label, valueFill: TONE_COLOR[d.read.competition.tone] });
  const y = 400;
  body.push(chipRow(L, y, R - L, chips.slice(0, 5), S));
  return frame(y + chipHeight(S) + 24, body, tone, d.footer, W, FOOT);
}

// ---------------------------------------------------------------------------
// /deals
// ---------------------------------------------------------------------------

export interface DealCardRow {
  name: string;
  icon: string | null;
  /** Green buy now, yellow worth a look, red risky. */
  tone: Tone;
  /** Short word beside the profit: "sells fast", "1-2 days". */
  speed: string;
  buyAt: number;
  listAt: number;
  vendor: boolean;
  /** Gold profit (hidden in shared copies, which show `roiBps` instead). */
  profit: number | null;
  roiBps: number | null;
  quantity: number | null;
  /** Short plain notes: "Safe bet · good markup · wall at 1s 89c". */
  notes?: string;
}

export interface DealsCardData {
  rows: DealCardRow[];
  /** Total estimated profit; null in shared copies. */
  total: number | null;
  /** Most to spend on one deal; null in shared copies. */
  perDeal?: number | null;
  footer: string;
}

/** The picture holds four deals in a 2 × 2 grid so it stays wide; the menu under it has them all. */
export const DEALS_ON_CARD = 6;
const CELL_H = 222;

export function dealsCardSvg(d: DealsCardData): string {
  const body: string[] = [];
  const rows = d.rows.slice(0, DEALS_ON_CARD);
  const head = `${d.rows.length} deal${d.rows.length === 1 ? "" : "s"}`;
  body.push(text(L, 80, head, { size: 56, bold: true }));
  if (d.perDeal !== undefined && d.perDeal !== null) {
    body.push(line(L + textWidth(head, 56, true) + 30, 78, 30, span("up to ", { fill: CARD.muted }) + moneySpans(d.perDeal, 30, { numberFill: CARD.muted }) + span(" each", { fill: CARD.muted })));
  }
  if (d.total !== null) {
    body.push(text(R - textWidth(coinText(d.total, true), 60, true) - 24, 80, "est. profit", { size: 28, fill: CARD.muted, anchor: "end" }));
    body.push(money(R, 82, d.total, { size: 60, bold: true, sign: true, numberFill: CARD.green, anchor: "end" }));
  }
  const top0 = 120;
  const one = rows.length === 1;
  const halfW = (R - L - 30) / 2;
  rows.forEach((r, i) => {
    // An odd last tile spans both columns so the grid stays even.
    const wide = one || (rows.length % 2 === 1 && i === rows.length - 1);
    const colW = wide ? R - L : halfW;
    const x0 = L + (wide ? 0 : (i % 2) * (colW + 30));
    const y0 = top0 + (one ? 0 : Math.floor(i / 2)) * (CELL_H + 16);
    const c = TONE_COLOR[r.tone];
    body.push(`<rect x="${x0}" y="${y0}" width="${f(colW)}" height="${CELL_H}" rx="22" fill="${CARD.raised}"/>`);
    body.push(iconTile(x0 + 22, y0 + 22, 84, r.icon, r.name, c));
    const x = x0 + 22 + 84 + 20;
    const right = x0 + colW - 22;
    const nameText = r.quantity ? `${r.quantity.toLocaleString("en-US")} × ${r.name}` : r.name;
    const ns = fitSize(nameText, right - x, 34, 26, true);
    body.push(text(x, y0 + 54, fit(nameText, right - x, ns, true), { size: ns, bold: true }));
    // Profit (or return) big, with a dot and how fast it sells.
    const py = y0 + 104;
    if (r.profit !== null) body.push(money(x, py, r.profit, { size: 44, bold: true, sign: true, numberFill: CARD.green }));
    else if (r.roiBps !== null) body.push(text(x, py, `+${Math.round(r.roiBps / 100).toLocaleString("en-US")}%`, { size: 44, bold: true, fill: CARD.green }));
    body.push(statusDot(right - textWidth(r.speed, 28) - 20, py - 10, 10, r.tone));
    body.push(text(right, py, r.speed, { size: 28, fill: CARD.muted, anchor: "end" }));
    // "buy ≤ 1g 2s → list 1g 80s"
    const muted = { fill: CARD.muted };
    body.push(line(x0 + 22, y0 + 156, 30, span("buy ≤ ", muted) + moneySpans(r.buyAt, 30, { bold: true }) + span(r.vendor ? "  → vendor " : "  → list ", muted) + moneySpans(r.listAt, 30, { bold: true })));
    if (r.notes) {
      const size = fitSize(r.notes, colW - 44, 26, 21);
      body.push(text(x0 + 22, y0 + 200, fit(r.notes, colW - 44, size), { size, fill: c }));
    }
  });
  const nRows = one ? 1 : Math.ceil(rows.length / 2);
  return frame(top0 + nRows * (CELL_H + 16) + 8, body, CARD.green, d.footer, W, FOOT);
}

// ---------------------------------------------------------------------------
// /portfolio
// ---------------------------------------------------------------------------

export interface PortfolioCardRow {
  name: string;
  icon: string | null;
  quantity: number;
  listed: number;
  /** What it would fetch after the AH cut; null when unknown or hidden. */
  worth: number | null;
  /** Unrealized change in basis points against cost, for the dot and shared copies. */
  changeBps: number | null;
}

export interface PortfolioCardData {
  /** Everything sold now; null in a gold-hidden copy. */
  worth: number | null;
  cash: number | null;
  inItems: number | null;
  realized: number | null;
  unrealized: number | null;
  /** Percent returns, always shown. */
  realizedBps: number | null;
  unrealizedBps: number | null;
  rows: PortfolioCardRow[];
  more: number;
  warning: string | null;
  footer: string;
}

export function portfolioCardSvg(d: PortfolioCardData): string {
  const body: string[] = [];
  const hidden = d.worth === null;
  body.push(text(L, 66, "PORTFOLIO", { size: 30, bold: true, fill: CARD.muted }));
  let y: number;
  if (!hidden) {
    body.push(line(L, 156, 84, moneySpans(d.worth!, 84, { bold: true }) + span("  if sold now", { size: 32, fill: CARD.muted })));
    y = 186;
  } else y = 90;
  if (d.warning) {
    body.push(statusDot(L + 12, y + 18, 11, "bad"));
    body.push(text(L + 34, y + 28, fit(d.warning, R - L - 40, 30), { size: 30, fill: CARD.red }));
    y += 50;
  }
  const signedPct = (bps: number | null) => (bps === null ? "—" : `${bps > 0 ? "+" : ""}${Math.round(bps / 100).toLocaleString("en-US")}%`);
  const pctFill = (bps: number | null) => (bps === null || Math.round(bps / 100) === 0 ? CARD.muted : bps > 0 ? CARD.green : CARD.red);
  const chips: ChipItem[] = hidden
    ? [
        { caption: "return on sales", value: signedPct(d.realizedBps), valueFill: pctFill(d.realizedBps) },
        { caption: "holdings if sold", value: signedPct(d.unrealizedBps), valueFill: pctFill(d.unrealizedBps) },
      ]
    : [
        { caption: "cash", moneyCopper: d.cash ?? 0 },
        { caption: "in items", moneyCopper: d.inItems ?? 0 },
        { caption: "profit made", moneyCopper: d.realized ?? 0, sign: true, valueFill: pctFill(d.realized) },
        { caption: "if sold", moneyCopper: d.unrealized ?? 0, sign: true, valueFill: pctFill(d.unrealized) },
      ];
  body.push(chipRow(L, y, R - L, chips, S));
  y += chipHeight(S) + 24;
  if (!d.rows.length) {
    body.push(text(L, y + 44, "Nothing held yet. Record a buy to start.", { size: 32, fill: CARD.muted }));
    y += 70;
  }
  // Holdings in two columns.
  const colW = (R - L - 30) / 2;
  const cellH = 112;
  d.rows.forEach((r, i) => {
    const x0 = L + (i % 2) * (colW + 30);
    const y0 = y + Math.floor(i / 2) * (cellH + 14);
    const tone: Tone = r.changeBps === null ? "neutral" : r.changeBps >= 0 ? "good" : "bad";
    body.push(`<rect x="${x0}" y="${y0}" width="${f(colW)}" height="${cellH}" rx="20" fill="${CARD.raised}"/>`);
    body.push(iconTile(x0 + 18, y0 + 16, 80, r.icon, r.name, TONE_COLOR[tone]));
    const x = x0 + 18 + 80 + 18;
    const right = x0 + colW - 20;
    const ns = fitSize(r.name, right - x - 160, 32, 24, true);
    body.push(text(x, y0 + 50, fit(r.name, right - x - 160, ns, true), { size: ns, bold: true }));
    body.push(text(x, y0 + 92, hidden ? (r.listed ? "on the AH" : "held") : `${r.quantity.toLocaleString("en-US")} held${r.listed ? ` · ${r.listed.toLocaleString("en-US")} listed` : ""}`, { size: 26, fill: CARD.muted }));
    if (!hidden && r.worth !== null) body.push(money(right, y0 + 50, r.worth, { size: 32, bold: true, anchor: "end" }));
    if (r.changeBps !== null) body.push(change(right, y0 + 92, r.changeBps, { size: 28, anchor: "end" }));
  });
  y += Math.ceil(d.rows.length / 2) * (cellH + 14);
  if (d.more > 0) {
    body.push(text(L, y + 34, `+ ${d.more} more`, { size: 28, fill: CARD.muted }));
    y += 44;
  }
  return frame(y + 10, body, CARD.blue, d.footer, W, FOOT);
}

/** "~0.4", "~12", "~1.2k" units per day. */
function perDay(n: number): string {
  if (n < 10) return `~${Math.round(n * 10) / 10}`;
  return `~${compact(n)}`;
}

/** "340", "1.2k", "18k". */
export function compact(n: number): string {
  if (n < 1000) return Math.round(n).toLocaleString("en-US");
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(n / 1000).toLocaleString("en-US")}k`;
}

// ---------------------------------------------------------------------------
// /invest
// ---------------------------------------------------------------------------

export type InvestBucket = "crafting" | "liquid-materials" | "consumables" | "flips";

export const BUCKET_STYLE: Record<InvestBucket, { label: string; color: string }> = {
  crafting: { label: "Crafting", color: CARD.blue },
  "liquid-materials": { label: "Materials", color: CARD.copper },
  consumables: { label: "Consumables", color: "#b48cf2" },
  flips: { label: "Flips", color: CARD.green },
};

export interface InvestCardRow {
  /** "Craft" or "Buy". */
  verb: string;
  name: string;
  quantity: number;
  icon: string | null;
  bucket: InvestBucket;
  capital: number;
  profit: number;
  /** Short note: "safe bet · 26 rivals". */
  note: string;
}

export interface InvestCardData {
  budget: number;
  allocated: number;
  unallocated: number;
  profit: number;
  rows: InvestCardRow[];
  warning: string | null;
  footer: string;
}

/** Steps on the picture (two per row); the plan rarely has more. */
export const INVEST_ON_CARD = 20;
const INV_CELL_H = 176;

export function investCardSvg(d: InvestCardData): string {
  const body: string[] = [];
  body.push(text(L, 64, "INVESTMENT PLAN", { size: 30, bold: true, fill: CARD.muted }));
  body.push(money(L, 150, d.profit, { size: 84, bold: true, sign: true, numberFill: d.profit >= 0 ? CARD.green : CARD.red }));
  body.push(text(L, 194, "est. profit if everything sells", { size: 28, fill: CARD.muted }));
  body.push(text(R, 64, "SPEND", { size: 30, bold: true, fill: CARD.muted, anchor: "end" }));
  body.push(money(R, 128, d.allocated, { size: 56, bold: true, anchor: "end" }));
  body.push(line(R, 176, 30, span("of ", { fill: CARD.muted }) + moneySpans(d.budget, 30, { numberFill: CARD.muted }) + span(" budget", { fill: CARD.muted }), "end"));
  let y = 230;
  if (d.warning) {
    body.push(text(L, y + 10, fit(`⚠ ${d.warning}`, R - L, 28), { size: 28, fill: CARD.yellow }));
    y += 46;
  }
  // Where the budget goes: one bar split by type, unspent in grey.
  const byBucket = new Map<InvestBucket, number>();
  for (const r of d.rows) byBucket.set(r.bucket, (byBucket.get(r.bucket) ?? 0) + r.capital);
  const total = Math.max(1, d.budget);
  let x = L;
  const barW = R - L;
  body.push(`<rect x="${L}" y="${y}" width="${barW}" height="44" rx="14" fill="${CARD.raised}"/>`);
  const legend: string[] = [];
  for (const [b, v] of [...byBucket].sort((a, c) => c[1] - a[1])) {
    const w = Math.max(6, (barW * v) / total);
    body.push(`<rect x="${f(x)}" y="${y}" width="${f(Math.min(w, L + barW - x))}" height="44" fill="${BUCKET_STYLE[b].color}"/>`);
    x += w;
    legend.push(`${b}`);
  }
  body.push(`<rect x="${L}" y="${y}" width="${barW}" height="44" rx="14" fill="none" stroke="${CARD.surface}" stroke-width="6"/>`);
  y += 84;
  let lx = L;
  for (const b of legend as InvestBucket[]) {
    const st = BUCKET_STYLE[b];
    body.push(`<rect x="${f(lx)}" y="${y - 22}" width="24" height="24" rx="6" fill="${st.color}"/>`);
    const label = `${st.label} `;
    body.push(line(lx + 34, y, 26, span(label, { fill: CARD.muted }) + moneySpans(byBucket.get(b)!, 26, { bold: true })));
    lx += 34 + textWidth(label, 26) + textWidth(coinText(byBucket.get(b)!), 26, true) + 40;
  }
  if (d.unallocated > 0) {
    body.push(`<rect x="${f(lx)}" y="${y - 22}" width="24" height="24" rx="6" fill="${CARD.raised}"/>`);
    body.push(line(lx + 34, y, 26, span("kept ", { fill: CARD.muted }) + moneySpans(d.unallocated, 26, { bold: true })));
  }
  y += 34;
  const rows = d.rows.slice(0, INVEST_ON_CARD);
  const halfW = (R - L - 30) / 2;
  rows.forEach((r, i) => {
    const wide = rows.length % 2 === 1 && i === rows.length - 1;
    const colW = wide ? R - L : halfW;
    const x0 = L + (wide ? 0 : (i % 2) * (halfW + 30));
    const y0 = y + Math.floor(i / 2) * (INV_CELL_H + 16);
    const c = BUCKET_STYLE[r.bucket].color;
    body.push(`<rect x="${f(x0)}" y="${y0}" width="${f(colW)}" height="${INV_CELL_H}" rx="22" fill="${CARD.raised}"/>`);
    body.push(text(x0 + 22 + 41, y0 + 42, `${i + 1}`, { size: 28, bold: true, fill: CARD.muted, anchor: "middle" }));
    body.push(iconTile(x0 + 22, y0 + 56, 82, r.icon, r.name, c));
    const tx = x0 + 22 + 82 + 20;
    const right = x0 + colW - 22;
    const title = `${r.verb.toUpperCase()} ${r.quantity > 1 ? `${r.quantity.toLocaleString("en-US")} × ` : ""}`;
    body.push(text(tx, y0 + 40, title, { size: 24, bold: true, fill: c }));
    const ns = fitSize(r.name, right - tx, 32, 24, true);
    body.push(text(tx, y0 + 78, fit(r.name, right - tx, ns, true), { size: ns, bold: true }));
    body.push(line(tx, y0 + 124, 32, moneySpans(r.capital, 32, { numberFill: CARD.muted }) + span("  →  ", { fill: CARD.muted }) + moneySpans(r.profit, 36, { bold: true, sign: true, numberFill: r.profit >= 0 ? CARD.green : CARD.red })));
    if (r.note) {
      const size = fitSize(r.note, right - tx, 24, 19);
      body.push(text(tx, y0 + 160, fit(r.note, right - tx, size), { size, fill: CARD.muted }));
    }
  });
  y += Math.ceil(rows.length / 2) * (INV_CELL_H + 16);
  if (d.rows.length > rows.length) {
    body.push(text(L, y + 30, `+${d.rows.length - rows.length} smaller steps: tap Details`, { size: 28, fill: CARD.muted }));
    y += 50;
  }
  return frame(y + 10, body, CARD.blue, d.footer, W, FOOT);
}
