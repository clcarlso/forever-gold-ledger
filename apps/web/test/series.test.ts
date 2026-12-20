import { describe, expect, it } from "vitest";
import { balanceSeries, dailyProfit, downsample, filterLedger, ledgerCsv, ledgerTotals, localDay, paginate, priceSummary, type LedgerRow } from "../lib/series";

const tz = "America/Chicago";
const row = (id: number, at: string, kind: string, cash: number, pnl = 0, itemId: number | null = 2589): LedgerRow => ({
  id, kind, itemId, quantity: 1, unitPriceCopper: Math.abs(cash), cashDeltaCopper: cash, realizedPnlDeltaCopper: pnl, source: "discord",
  occurredAt: new Date(at), reversesId: null, reversedById: null,
});

const txs = [
  row(1, "2026-12-18T15:00:00Z", "buy", -1000),
  row(2, "2026-12-19T15:00:00Z", "sell", 1500, 450),
  row(3, "2026-12-20T03:00:00Z", "buy", -200, 0, 2770), // Dec 19 evening in Chicago
  row(4, "2026-12-20T18:00:00Z", "sell", 300, 80, 2770),
];
const now = new Date("2026-12-20T20:00:00Z");

describe("dashboard series", () => {
  it("uses the user's local day", () => {
    expect(localDay(new Date("2026-12-20T03:00:00Z"), tz)).toBe("2026-12-19");
  });

  it("walks balances back from today's totals", () => {
    const s = balanceSeries(txs, { cash: 10_600, realizedPnl: 530 }, { now, timeZone: tz, days: 4 });
    expect(s.cash.map((p) => p.day)).toEqual(["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]);
    expect(s.cash.map((p) => p.value)).toEqual([10_000, 9_000, 10_300, 10_600]);
    expect(s.realized.map((p) => p.value)).toEqual([0, 0, 450, 530]);
  });

  it("sums realized profit per day", () => {
    expect(dailyProfit(txs, { now, timeZone: tz, days: 3 }).map((p) => p.value)).toEqual([0, 450, 80]);
  });

  it("filters, totals and pages the ledger", () => {
    const sells = filterLedger(txs, { kind: "sell" }, tz);
    expect(sells.map((t) => t.id)).toEqual([2, 4]);
    expect(filterLedger(txs, { itemIds: [2770] }, tz).map((t) => t.id)).toEqual([3, 4]);
    expect(filterLedger(txs, { from: "2026-12-19", to: "2026-12-19" }, tz).map((t) => t.id)).toEqual([2, 3]);
    expect(ledgerTotals(txs)).toMatchObject({ count: 4, bought: 1200, sold: 1800, realized: 530 });
    expect(paginate([1, 2, 3, 4, 5], 9, 2)).toEqual({ rows: [5], page: 3, pages: 3 });
  });

  it("writes CSV that spreadsheets read as text", () => {
    const csv = ledgerCsv([{ ...txs[0]!, itemName: '=HYPERLINK("x"), "Bar"' }]);
    const line = csv.split("\r\n")[1]!;
    expect(line).toContain(`"'=HYPERLINK(""x""), ""Bar"""`);
    expect(line).toContain(",-1000,-0.1000,");
  });

  it("summarizes and downsamples prices", () => {
    const pts = Array.from({ length: 10 }, (_, i) => ({ observedAt: new Date(now.getTime() - (9 - i) * 86_400_000), minUnitPrice: 100 + i * 10, totalQuantity: 5 }));
    expect(priceSummary(pts, now)).toMatchObject({ last: 190, low: 100, high: 190, median: 140, change7dPct: 58.3 });
    const d = downsample(pts, 4);
    expect(d.length).toBeLessThanOrEqual(4);
    expect(d[0]!.minUnitPrice).toBe(100);
  });
});
