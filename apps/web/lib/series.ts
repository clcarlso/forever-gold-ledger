/**
 * Pure helpers that turn ledger rows and stored prices into chart series and
 * filtered ledger pages. No database or Next.js imports, so they are unit tested.
 */

export interface LedgerRow {
  id: number;
  kind: string;
  itemId: number | null;
  quantity: number | null;
  unitPriceCopper: number | null;
  cashDeltaCopper: number;
  realizedPnlDeltaCopper: number;
  source: string;
  occurredAt: Date;
  reversesId: number | null;
  reversedById: number | null;
}

export interface Point {
  /** Local calendar day, YYYY-MM-DD, in the user's time zone. */
  day: string;
  value: number;
}

/** YYYY-MM-DD of an instant in a time zone. */
export function localDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** Every calendar day from `from` to `to` inclusive (YYYY-MM-DD strings). */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d <= end && out.length < 3660) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/**
 * End-of-day cash and cumulative realized profit for each of the last `days`
 * days, walking back from today's balances so the last point always matches
 * the portfolio cards.
 */
export function balanceSeries(
  txs: readonly LedgerRow[],
  current: { cash: number; realizedPnl: number },
  opts: { now: Date; timeZone: string; days: number },
): { cash: Point[]; realized: Point[] } {
  const today = localDay(opts.now, opts.timeZone);
  const start = new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (opts.days - 1));
  const days = daysBetween(start.toISOString().slice(0, 10), today);
  const cashByDay = new Map<string, number>();
  const pnlByDay = new Map<string, number>();
  for (const t of txs) {
    const d = localDay(t.occurredAt, opts.timeZone);
    cashByDay.set(d, (cashByDay.get(d) ?? 0) + t.cashDeltaCopper);
    pnlByDay.set(d, (pnlByDay.get(d) ?? 0) + t.realizedPnlDeltaCopper);
  }
  const cash: Point[] = [];
  const realized: Point[] = [];
  let c = current.cash;
  let r = current.realizedPnl;
  // Changes dated after today (clock skew) are already in the current balances.
  for (const [d, v] of cashByDay) if (d > today) c -= v;
  for (const [d, v] of pnlByDay) if (d > today) r -= v;
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i]!;
    cash.unshift({ day: d, value: c });
    realized.unshift({ day: d, value: r });
    c -= cashByDay.get(d) ?? 0;
    r -= pnlByDay.get(d) ?? 0;
  }
  return { cash, realized };
}

/** Realized profit booked on each of the last `days` days (0 on quiet days). */
export function dailyProfit(txs: readonly LedgerRow[], opts: { now: Date; timeZone: string; days: number }): Point[] {
  const today = localDay(opts.now, opts.timeZone);
  const start = new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (opts.days - 1));
  const byDay = new Map<string, number>();
  for (const t of txs) {
    if (!t.realizedPnlDeltaCopper) continue;
    const d = localDay(t.occurredAt, opts.timeZone);
    byDay.set(d, (byDay.get(d) ?? 0) + t.realizedPnlDeltaCopper);
  }
  return daysBetween(start.toISOString().slice(0, 10), today).map((day) => ({ day, value: byDay.get(day) ?? 0 }));
}

export const LEDGER_KINDS = ["buy", "craft", "list", "unlist", "sell", "adjust", "reversal"] as const;

export interface LedgerFilter {
  kind?: string;
  /** Item ids whose name matched the search box. */
  itemIds?: number[];
  /** YYYY-MM-DD, inclusive, in the user's time zone. */
  from?: string;
  to?: string;
}

export function filterLedger<T extends LedgerRow>(txs: readonly T[], f: LedgerFilter, timeZone: string): T[] {
  return txs.filter((t) => {
    if (f.kind && t.kind !== f.kind) return false;
    if (f.itemIds && (t.itemId === null || !f.itemIds.includes(t.itemId))) return false;
    if (f.from || f.to) {
      const d = localDay(t.occurredAt, timeZone);
      if (f.from && d < f.from) return false;
      if (f.to && d > f.to) return false;
    }
    return true;
  });
}

export function paginate<T>(rows: readonly T[], page: number, perPage: number): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { rows: rows.slice((p - 1) * perPage, p * perPage), page: p, pages };
}

/** Totals for the rows on screen, so a filtered view answers "how much did I make on X". */
export function ledgerTotals(txs: readonly LedgerRow[]) {
  let bought = 0;
  let sold = 0;
  let cash = 0;
  let realized = 0;
  for (const t of txs) {
    cash += t.cashDeltaCopper;
    realized += t.realizedPnlDeltaCopper;
    if (t.kind === "buy") bought += -t.cashDeltaCopper;
    if (t.kind === "sell") sold += t.cashDeltaCopper;
  }
  return { count: txs.length, bought, sold, cash, realized };
}

const csvCell = (v: unknown): string => {
  const s = v === null || v === undefined ? "" : String(v);
  // Quote everything that could break a cell; prefix formula starters so spreadsheets show text.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Spreadsheet-friendly ledger: copper amounts as whole numbers plus a gold column. */
export function ledgerCsv(rows: readonly (LedgerRow & { itemName: string | null })[]): string {
  const head = ["id", "occurred_at_utc", "kind", "item_id", "item", "quantity", "unit_price_copper", "cash_change_copper", "cash_change_gold", "realized_change_copper", "source", "reverses", "reversed_by"];
  const lines = rows.map((t) =>
    [
      t.id,
      t.occurredAt.toISOString(),
      t.kind,
      t.itemId,
      t.itemName,
      t.quantity,
      t.unitPriceCopper,
      t.cashDeltaCopper,
      (t.cashDeltaCopper / 10_000).toFixed(4),
      t.realizedPnlDeltaCopper,
      t.source,
      t.reversesId,
      t.reversedById,
    ]
      .map(csvCell)
      .join(","),
  );
  return [head.join(","), ...lines].join("\r\n") + "\r\n";
}

export interface PricePoint {
  observedAt: Date;
  minUnitPrice: number;
  totalQuantity: number;
}

/** Headline numbers for an item's stored lowest prices. */
export function priceSummary(points: readonly PricePoint[], now: Date) {
  const prices = points.map((p) => p.minUnitPrice).filter((p) => p > 0);
  if (!prices.length) return null;
  const sorted = [...prices].sort((a, b) => a - b);
  const median = sorted[Math.floor((sorted.length - 1) / 2)]!;
  const last = points[points.length - 1]!;
  const weekAgo = now.getTime() - 7 * 86_400_000;
  const before = [...points].reverse().find((p) => p.observedAt.getTime() <= weekAgo && p.minUnitPrice > 0);
  const change7dPct = before ? Math.round(((last.minUnitPrice - before.minUnitPrice) / before.minUnitPrice) * 1000) / 10 : null;
  return { last: last.minUnitPrice, lastSupply: last.totalQuantity, low: sorted[0]!, high: sorted[sorted.length - 1]!, median, samples: prices.length, change7dPct };
}

/** At most `max` points, keeping each bucket's lowest price (spikes down matter to a buyer). */
export function downsample(points: readonly PricePoint[], max: number): PricePoint[] {
  if (points.length <= max) return [...points];
  const size = Math.ceil(points.length / max);
  const out: PricePoint[] = [];
  for (let i = 0; i < points.length; i += size) {
    const bucket = points.slice(i, i + size).filter((p) => p.minUnitPrice > 0);
    if (!bucket.length) continue;
    out.push(bucket.reduce((a, b) => (b.minUnitPrice < a.minUnitPrice ? b : a)));
  }
  return out;
}
