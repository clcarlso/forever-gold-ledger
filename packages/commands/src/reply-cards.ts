import { wrap, CARD, CARD_W, type ChipItem, TONE_COLOR, change, chipRow, coinText, fit, frame, iconTile, line, money, moneySpans, span, sparkline, status, statusDot, text, textWidth, type Tone } from "./card";

/**
 * The image cards at the top of /price, /deals and /portfolio. Each takes
 * plain numbers (copper) and returns an SVG document; card.ts rasterizes it.
 */

const L = 32; // left margin
const R = CARD_W - 32; // right edge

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
  /** The market read under the numbers. Each part is left out when there is no data for it. */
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
  /** How long your units take to sell: "~3 hours". */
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
  // Header: icon, name, verdict.
  body.push(iconTile(L, 28, 96, d.icon, d.name, tone));
  const nameX = L + 96 + 22;
  const title = d.quantity > 1 ? `${d.quantity.toLocaleString("en-US")} × ${d.name}` : d.name;
  body.push(text(nameX, 68, fit(title, R - nameX, 34, true), { size: 34, bold: true }));
  body.push(status(nameX, 110, d.verdict.label, d.verdict.tone, 26).svg);

  // Big price and the normal price on the right.
  let y = 200;
  if (d.lowest !== null) {
    body.push(line(L, y, 60, moneySpans(d.lowest, 60, { bold: true }) + span("  each", { size: 24, fill: CARD.muted })));
  } else {
    body.push(text(L, y, "None listed", { size: 48, bold: true, fill: CARD.muted }));
  }
  if (d.normal !== null) {
    body.push(text(R, y - 40, "normal", { size: 20, fill: CARD.muted, anchor: "end" }));
    body.push(money(R, y - 4, d.normal, { size: 30, anchor: "end" }));
  }

  // Trend line.
  y += 28;
  if (d.trend.length >= 2) {
    const levels = [
      ...(d.read?.floor != null ? [{ value: d.read.floor, color: CARD.green, label: `floor ${coinText(d.read.floor)}` }] : []),
      ...(d.read?.ceiling != null ? [{ value: d.read.ceiling, color: CARD.red, label: `ceiling ${coinText(d.read.ceiling)}` }] : []),
    ];
    body.push(sparkline(d.trend, { x: L, y, w: R - L, h: 130 }, { color: CARD.blue, reference: d.normal, endColor: tone, levels }));
    if (d.trendSpan) body.push(text(L, y + 156, `last ${d.trendSpan}`, { size: 18, fill: CARD.muted }));
    y += 172;
  } else {
    body.push(`<rect x="${L}" y="${y}" width="${R - L}" height="64" rx="14" fill="${CARD.raised}"/>`);
    body.push(text(CARD_W / 2, y + 41, "Trend line appears after 2 hourly prices", { size: 22, fill: CARD.muted, anchor: "middle" }));
    y += 84;
  }

  // Chips: sales, listed, 7-day change, and the total when buying several.
  const chips: ChipItem[] = [];
  if (d.quantity > 1 && d.total !== null) chips.push({ caption: `total ${d.quantity}`, moneyCopper: d.total });
  chips.push({ caption: "sold / day", value: d.soldPerDay === null ? "…" : perDay(d.soldPerDay) });
  if (d.listed !== null) chips.push({ caption: "listed", value: compact(d.listed) });
  if (d.change7dBps !== null) {
    const p = Math.round(Math.abs(d.change7dBps) / 100);
    chips.push({ caption: "7 days", value: p < 1 ? "▶ 0%" : `${d.change7dBps > 0 ? "▲" : "▼"} ${p}%`, valueFill: p < 1 ? CARD.muted : d.change7dBps > 0 ? CARD.red : CARD.green });
  }
  body.push(chipRow(L, y, R - L, chips.slice(0, 4)));
  y += 78;
  if (d.read) y = marketRead(body, y, d.read);
  return frame(y + 20, body, tone, d.footer);
}

/** Section caption: small caps with a rule after it. */
function caption(body: string[], y: number, label: string, right?: string): void {
  body.push(text(L, y, label, { size: 18, bold: true, fill: CARD.muted }));
  const w = textWidth(label, 18, true) + 14;
  const rw = right ? textWidth(right, 18) + 14 : 0;
  body.push(`<line x1="${L + w}" x2="${R - rw}" y1="${y - 6}" y2="${y - 6}" stroke="${CARD.line}" stroke-width="2"/>`);
  if (right) body.push(text(R, y, right, { size: 18, fill: CARD.muted, anchor: "end" }));
}

/** Why the verdict, the buy/sell signal, four market chips, the order book and the best times. */
function marketRead(body: string[], y: number, r: PriceRead): number {
  const why = [r.reason, r.signal?.reason].filter(Boolean);
  if (why.length || r.signal) {
    y += 46;
    caption(body, y, "WHY");
    if (r.signal) {
      y += 40;
      body.push(status(L, y, r.signal.label, r.signal.tone, 26).svg);
    }
    for (const sentence of why) {
      for (const l of wrap(sentence!, R - L, 22, 3)) {
        y += 32;
        body.push(text(L, y, l, { size: 22, fill: CARD.text }));
      }
    }
  }
  const chips: ChipItem[] = [];
  if (r.swing) chips.push({ caption: "swing / day", value: `${r.swing.label} ${r.swing.pct}%`, valueFill: TONE_COLOR[r.swing.tone] });
  if (r.spread) chips.push({ caption: "spread", value: `${r.spread.label}`, valueFill: TONE_COLOR[r.spread.tone] });
  if (r.competition) chips.push({ caption: "rivals", value: r.competition.label, valueFill: TONE_COLOR[r.competition.tone] });
  if (r.sellsIn) chips.push({ caption: "sells in", value: r.sellsIn });
  if (chips.length) {
    y += 18;
    body.push(chipRow(L, y, R - L, chips));
    y += 78;
  }
  if (r.book.length) {
    y += 46;
    caption(body, y, "ORDER BOOK", r.within5 !== null ? `${r.within5.toLocaleString("en-US")} within 5% of cheapest` : undefined);
    const max = Math.max(...r.book.map((l) => l.quantity));
    const priceW = 150;
    const qtyW = 130;
    const barX = L + priceW + 12;
    const barW = R - qtyW - barX;
    y += 14;
    r.book.forEach((l, i) => {
      const top = y + i * 38;
      const w = Math.max(6, (l.quantity / max) * barW);
      const fill = l.wall ? CARD.yellow : i === 0 ? CARD.green : CARD.blue;
      body.push(money(L + priceW, top + 25, l.price, { size: 22, bold: i === 0, anchor: "end" }));
      body.push(`<rect x="${barX}" y="${top + 6}" width="${barW}" height="24" rx="6" fill="${CARD.raised}"/>`);
      body.push(`<rect x="${barX}" y="${top + 6}" width="${w.toFixed(1)}" height="24" rx="6" fill="${fill}" fill-opacity="${l.wall ? 0.9 : 0.75}"/>`);
      body.push(text(R, top + 25, `${l.quantity.toLocaleString("en-US")}${l.wall ? " wall" : ""}`, { size: 20, bold: l.wall, fill: l.wall ? CARD.yellow : CARD.text, anchor: "end" }));
    });
    y += r.book.length * 38;
    if (r.bookMore > 0) {
      y += 26;
      body.push(text(L + priceW, y, `+${r.bookMore.toLocaleString("en-US")} more above`, { size: 18, fill: CARD.muted, anchor: "end" }));
    }
  }
  if (r.bestTimes) {
    y += 46;
    caption(body, y, "BEST TIMES");
    for (const l of wrap(r.bestTimes, R - L, 22, 2)) {
      y += 32;
      body.push(text(L, y, l, { size: 22 }));
    }
  }
  return y;
}

// ---------------------------------------------------------------------------
// /deals
// ---------------------------------------------------------------------------

export interface DealCardRow {
  name: string;
  icon: string | null;
  /** Green buy now, yellow worth a look, red risky. */
  tone: Tone;
  /** Short word under the profit: "sells fast", "1-2 days". */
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

const ROW_H = 112;
const NOTE_H = 30;

export function dealsCardSvg(d: DealsCardData): string {
  const body: string[] = [];
  const one = d.perDeal !== undefined && d.perDeal !== null;
  body.push(text(L, one ? 54 : 64, `${d.rows.length} deal${d.rows.length === 1 ? "" : "s"}`, { size: 36, bold: true }));
  if (one) body.push(line(L, 84, 20, span("up to ", { fill: CARD.muted }) + moneySpans(d.perDeal!, 20, { numberFill: CARD.muted }) + span(" each", { fill: CARD.muted })));
  if (d.total !== null) {
    body.push(text(R, 34, "est. profit", { size: 18, fill: CARD.muted, anchor: "end" }));
    body.push(money(R, 70, d.total, { size: 36, bold: true, sign: true, numberFill: CARD.green, anchor: "end" }));
  }
  let y = 96;
  for (const r of d.rows) {
    body.push(`<line x1="${L}" x2="${R}" y1="${y}" y2="${y}" stroke="${CARD.line}" stroke-width="2"/>`);
    const top = y + 18;
    body.push(iconTile(L, top, 76, r.icon, r.name, TONE_COLOR[r.tone]));
    const x = L + 76 + 18;
    const rightW = 190;
    const nameText = r.quantity ? `${r.quantity.toLocaleString("en-US")} × ${r.name}` : r.name;
    body.push(text(x, top + 32, fit(nameText, R - rightW - x - 8, 28, true), { size: 28, bold: true }));
    // "buy ≤ 1g 2s → list 1g 80s"
    const sub = 22;
    const muted = { fill: CARD.muted };
    body.push(line(x, top + 68, sub, span("buy ≤ ", muted) + moneySpans(r.buyAt, sub, { bold: true }) + span(r.vendor ? "  → vendor " : "  → list ", muted) + moneySpans(r.listAt, sub, { bold: true })));
    // Right: profit (or return) and a dot with how fast it sells.
    if (r.profit !== null) body.push(money(R, top + 34, r.profit, { size: 32, bold: true, sign: true, numberFill: CARD.green, anchor: "end" }));
    else if (r.roiBps !== null) body.push(text(R, top + 34, `+${Math.round(r.roiBps / 100).toLocaleString("en-US")}%`, { size: 32, bold: true, fill: CARD.green, anchor: "end" }));
    const sw = textWidth(r.speed, 20);
    body.push(statusDot(R - sw - 16, top + 61, 8, r.tone));
    body.push(text(R, top + 68, r.speed, { size: 20, fill: CARD.muted, anchor: "end" }));
    if (r.notes) body.push(text(x, top + 98, fit(r.notes, R - x, 20), { size: 20, fill: TONE_COLOR[r.tone] }));
    y += ROW_H + (r.notes ? NOTE_H : 0);
  }
  return frame(y + 8, body, CARD.green, d.footer);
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
  body.push(text(L, 60, "Portfolio", { size: 30, bold: true, fill: CARD.muted }));
  let y = 60;
  if (!hidden) {
    body.push(line(L, 130, 60, moneySpans(d.worth!, 60, { bold: true }) + span("  if sold now", { size: 22, fill: CARD.muted })));
    y = 160;
  } else {
    y = 84;
  }
  if (d.warning) {
    body.push(statusDot(L + 10, y + 12, 9, "bad"));
    body.push(text(L + 28, y + 20, fit(d.warning, R - L - 30, 22), { size: 22, fill: CARD.red }));
    y += 40;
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
  body.push(chipRow(L, y, R - L, chips));
  y += 78 + 18;
  if (!d.rows.length) {
    body.push(text(L, y + 34, "Nothing held yet. Record a buy to start.", { size: 24, fill: CARD.muted }));
    y += 56;
  }
  for (const r of d.rows) {
    body.push(`<line x1="${L}" x2="${R}" y1="${y}" y2="${y}" stroke="${CARD.line}" stroke-width="2"/>`);
    const top = y + 12;
    const tone: Tone = r.changeBps === null ? "neutral" : r.changeBps >= 0 ? "good" : "bad";
    body.push(iconTile(L, top, 60, r.icon, r.name, TONE_COLOR[tone]));
    const x = L + 60 + 16;
    body.push(text(x, top + 26, fit(r.name, R - 200 - x, 26, true), { size: 26, bold: true }));
    body.push(text(x, top + 54, hidden ? (r.listed ? "on the AH" : "held") : `${r.quantity.toLocaleString("en-US")} held${r.listed ? ` · ${r.listed.toLocaleString("en-US")} listed` : ""}`, { size: 20, fill: CARD.muted }));
    if (!hidden && r.worth !== null) body.push(money(R, top + 28, r.worth, { size: 28, bold: true, anchor: "end" }));
    if (r.changeBps !== null) body.push(change(R, top + 56, r.changeBps, { size: 20, anchor: "end" }));
    y += 84;
  }
  if (d.more > 0) {
    body.push(text(L, y + 30, `+ ${d.more} more`, { size: 22, fill: CARD.muted }));
    y += 40;
  }
  return frame(y + 10, body, CARD.blue, d.footer);
}

/** "~0.4", "~12", "~1.2k" units per day. */
function perDay(n: number): string {
  if (n < 10) return `~${Math.round(n * 10) / 10}`;
  return `~${compact(n)}`;
}

/** "340", "1.2k", "18k". */
function compact(n: number): string {
  if (n < 1000) return Math.round(n).toLocaleString("en-US");
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(n / 1000).toLocaleString("en-US")}k`;
}
