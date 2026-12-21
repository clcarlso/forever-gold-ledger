import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cid, execute, interact, type CommandEnv, type Invocation } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, MarketService, seedFromFixture } from "@fgl/market";
import { indicators } from "@fgl/engine";
import { buyMeter } from "../src/stock";
import { chartPageSvg, depthPageSvg, planPageSvg, signalsPageSvg } from "../src/item-pages";

const head = { name: "Copper Bar", icon: null, tab: "Chart", price: 72_50, footer: "f" };
const pts = Array.from({ length: 30 * 24 }, (_, i) => ({ observedAt: new Date(Date.UTC(2026, 10, 20) + i * 3_600_000), minUnitPrice: 9000 + Math.round(Math.sin(i / 30) * 1500), totalQuantity: 300 + (i % 50) }));
const ind = indicators(pts)!;

describe("item pages", () => {
  it("chart page draws candles, averages, the band, floor and ceiling, and supply", () => {
    const svg = chartPageSvg({ ...head, ind, floor: 7600, ceiling: 10400, soldDaily: [5, 8, null, 12], timeZone: "America/Chicago" });
    expect((svg.match(/<rect x="[\d.]+" y="[\d.]+" width="[\d.]+" height="[\d.]+" fill="#(2fbf55|f0585a)" rx="2"/g) ?? []).length).toBe(30);
    for (const s of ["floor", "ceiling", "listed", "SOLD / DAY", "1 candle = 1 day", "24 HOURS", "normal band"]) expect(svg, s).toContain(s);
  });

  it("signals page has the buy-o-meter, RSI and range bars", () => {
    const meter = buyMeter({ trend: null, ind, signals: null, analysis: null, liq: { score: 80, label: "Sells fast", supplyDays: 1, frontDays: 0.1, behindDays: 2 } });
    expect(meter.reasons.map((r) => r.text)).toContain("Sells fast");
    const svg = signalsPageSvg({ ...head, ind, meter, swing: { label: "Some", pct: 6, tone: "neutral" }, signal: { label: "Buy signal", tone: "good", reason: "Under its floor." } });
    for (const s of ["BUY-O-METER", "RSI", "30-DAY RANGE", "NORMAL BAND", "Buy signal"]) expect(svg, s).toContain(s);
  });

  it("buy-o-meter leans buy when cheap and oversold, sell when pricey and overbought", () => {
    const cheap = buyMeter({ trend: { vsMedianBps: -2500, verdict: "very-cheap" } as never, ind: { ...ind, rsi: 22, rsiZone: "oversold", bandPosition: 0.05 }, signals: { signal: "buy-dip" } as never, analysis: null, liq: null });
    const pricey = buyMeter({ trend: { vsMedianBps: 3000, verdict: "very-pricey" } as never, ind: { ...ind, rsi: 80, rsiZone: "overbought", bandPosition: 0.95 }, signals: { signal: "sell-high" } as never, analysis: null, liq: null });
    expect(cheap.score).toBeGreaterThan(40);
    expect(pricey.score).toBeLessThan(-40);
    expect(cheap.reasons[0]!.tone).toBe("good");
  });

  it("depth page shows the climb, walls and the typical price", () => {
    const svg = depthPageSvg({ ...head, levels: [{ price: 7250, quantity: 4, wall: false }, { price: 7999, quantity: 220, wall: true }, { price: 8500, quantity: 25, wall: false }], typical: 9100, yourLast: 7999, quantity: 20, spread: { label: "Wide 20%", tone: "good", gapBps: 2000, next: 7999 }, competition: { label: "Busy", tone: "watch", near: 6, undercuts: 2, ladder: true }, within5: 4, totalUnits: 249 });
    for (const s of ["wall 220", "typical 91s", "your 20", "Wide 20%", "UNDERCUTS", "WITHIN 5%"]) expect(svg, s).toContain(s);
  });

  it("trade plan splits the sale into cost, AH cut, fees and profit, and shows your position", () => {
    const svg = planPageSvg({ ...head, quantity: 20, cost: 150_000, listAt: 9_100, cutBps: 500, allowance: 182, maxBuy: 6_800, targetRoiBps: 2500, sellsIn: "~5h", holding: { quantity: 30, averageCost: 12_000, worth: 260_000 } });
    for (const s of ["BUY 20 NOW, RELIST AT", "you pay", "AH 5%", "deposit &amp; undercuts", "you keep", "BREAK-EVEN", "Over your cap", "YOU HOLD", "WORTH NOW"]) expect(svg, s).toContain(s);
  });
});

describe("tabs under /price", () => {
  let h: DbHandle;
  let env: CommandEnv;
  beforeAll(async () => {
    h = await openMigratedDb("pglite://memory");
    const adapter = new FixtureAdapter();
    await seedFromFixture(h.db, adapter);
    env = { db: h.db, market: new MarketService(h.db, { adapter }), ledger: new Ledger(h.db), now: () => new Date("2026-12-20T06:23:00Z"), allowedGuildIds: [], allowedUserIds: [], defaultCharacter: adapter.data.defaultCharacter };
  });
  afterAll(() => h.close());
  const caller = { discordUserId: "tabber", guildId: null };

  it("the summary is one picture with every view, and old tab buttons still work", async () => {
    const summary = await execute(env, { name: "price", options: { item: "Copper Bar", quantity: 5 }, interactionId: "t0", caller } satisfies Invocation);
    expect(summary.files?.map((f) => f.name)).toEqual(["price.png"]);
    expect((summary.controls ?? []).flat().some((c) => c.id.startsWith(cid("it", "c")))).toBe(false);
    for (const [code, file] of [["c", "chart.png"], ["s", "signals.png"], ["d", "depth.png"], ["t", "plan.png"]] as const) {
      const page = await interact(env, { customId: cid("it", code, 2840, 5), interactionId: `t-${code}`, caller });
      expect(page.files?.map((f) => f.name), code).toEqual([file]);
    }
  });

  it("the /price board puts sections two to a row and draws the order book ladder", async () => {
    const { dashboardSvg } = await import("../src/price-board");
    const { bookPanelSvg, PAGE_HEADER_H } = await import("../src/item-pages");
    const book = bookPanelSvg({ levels: [{ price: 72_50, quantity: 4, wall: false }, { price: 79_99, quantity: 220, wall: true }], more: 30, within5: 4, yourLast: 72_50, quantity: 4, sellsIn: "~5h", bestTimes: "cheapest 4–7 AM" });
    for (const t of ["220 wall", "+30 more above", "4 within 5% of cheapest", "YOURS SELL IN", "BEST TIMES"]) expect(book, t).toContain(t);
    const chart = chartPageSvg({ ...head, ind, floor: 7600, ceiling: 10400, soldDaily: [], timeZone: "UTC" });
    const svg = dashboardSvg([
      { title: "Price now", color: "#fff", svg: book },
      { title: "Price chart", color: "#fff", svg: chart, cropTop: PAGE_HEADER_H },
      { title: "Order book", color: "#fff", svg: book },
    ]);
    for (const t of ["PRICE NOW", "PRICE CHART", "ORDER BOOK"]) expect(svg, t).toContain(t);
    expect(svg).toMatch(/^<svg[^>]+width="2484"/);
    expect(svg).toContain(`viewBox="0 ${PAGE_HEADER_H} 1200`);
  });

  it("deals and portfolio menus open an item's page", async () => {
    const r = await interact(env, { customId: cid("io"), values: ["2840"], interactionId: "io-1", caller });
    expect(r.files?.map((f) => f.name)).toEqual(["price.png"]);
    const deals = await execute(env, { name: "deals", options: {}, interactionId: "d-1", caller });
    expect((deals.controls ?? []).flat().some((c) => c.id === cid("io"))).toBe(true);
  });
});
