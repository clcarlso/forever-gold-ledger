import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute, renderText, type CommandEnv, type Invocation } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, ItemIconCache, MarketService, seedFromFixture } from "@fgl/market";
import { coinText, coins, fetchIconData, fit, iconImages, messageCard, renderCardPng, textWidth } from "../src/card";
import { dashboardSvg } from "../src/price-board";
import { WOW_FONT } from "../src/wow";
import { dealsCardSvg, portfolioCardSvg, priceCardSvg } from "../src/reply-cards";
import { trendSeries } from "../src/handlers";

// A 1×1 JPEG is enough to prove the image is embedded.
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z", "base64");
const fakeFetch = (async (url: string | URL | Request) => {
  const u = String(url);
  if (u.includes("missing")) return new Response("nope", { status: 404 });
  return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
}) as typeof fetch;
const iconFor = (id: number) => `https://render.worldofwarcraft.com/classic-us/icons/56/item_${id}.jpg`;

describe("card pieces", () => {
  it("writes money as coins, rounded for reading", () => {
    expect(coinText(12_345_678)).toBe("1,235g");
    expect(coinText(72_50)).toBe("72s 50c");
    expect(coinText(3_20_45)).toBe("3g 20s");
    expect(coinText(1_00_00, true)).toBe("+1g");
    expect(coinText(-45)).toBe("-45c");
    expect(coins(0)).toEqual([{ n: 0, unit: "c" }]);
  });

  it("cuts long names with an ellipsis", () => {
    expect(fit("Short", 400, 28)).toBe("Short");
    const cut = fit("Peacebloom and a very long herb name that will not fit", 300, 28, true);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut.length).toBeLessThan(30);
  });

  it("squeezes a month of hourly prices into a short line", () => {
    const pts = Array.from({ length: 720 }, (_, i) => ({ minUnitPrice: i }));
    const s = trendSeries(pts, 60);
    expect(s).toHaveLength(60);
    expect(s[0]).toBeLessThan(s[59]!);
    expect(trendSeries(pts.slice(0, 10))).toHaveLength(10);
  });

  it("downloads icons only from Blizzard's render host, and draws a letter when there is none", async () => {
    expect(await fetchIconData("https://evil.example.com/x.jpg", fakeFetch)).toBeNull();
    expect(await fetchIconData("http://render.worldofwarcraft.com/x.jpg", fakeFetch)).toBeNull();
    expect(await fetchIconData(iconFor(1), fakeFetch)).toMatch(/^data:image\/jpeg;base64,/);
    const icons = await iconImages(new ItemIconCache({ iconUrl: async (id) => (id === 2 ? `https://render.worldofwarcraft.com/missing_${id}.jpg` : iconFor(id)) }), [1, 2], 500, fakeFetch);
    expect(icons.get(1)).toMatch(/^data:image\/jpeg/);
    expect(icons.get(2)).toBeNull();
    const svg = priceCardSvg({ ...PRICE, icon: null });
    expect(svg).toContain(">C</text>"); // the letter tile for Copper Bar
  });

  it("gives up on slow icons instead of holding the reply", async () => {
    const t = Date.now();
    const icons = await iconImages(new ItemIconCache({ iconUrl: () => new Promise(() => {}) }), [1], 100, fakeFetch);
    expect(icons.get(1)).toBeNull();
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

const PRICE = {
  name: "Copper Bar",
  quantity: 20,
  icon: "data:image/jpeg;base64,AAAA",
  verdict: { label: "Cheap now", tone: "good" as const },
  lowest: 72_50,
  total: 15_20_00,
  normal: 91_00,
  trend: [9000, 9500, 8800, 7250],
  trendSpan: "30 days",
  change7dBps: -820,
  soldPerDay: 42.3,
  listed: 1240,
  footer: "Normal Horde US · Blizzard · 12 min old",
};

describe("reply cards", () => {
  it("price card: icon, verdict, big price, trend and numbers", async () => {
    const svg = priceCardSvg(PRICE);
    expect(svg).toContain('href="data:image/jpeg;base64,AAAA"');
    expect(svg).toContain("Cheap now");
    expect(svg).toContain("20 × Copper Bar");
    expect(svg).toContain("~42");
    expect(svg).toContain("1.2k");
    expect(svg).toContain("▼ 8%");
    expect(svg).toContain("<path"); // the trend line
    const png = await renderCardPng(svg);
    expect(png?.subarray(1, 4).toString()).toBe("PNG");
  });

  it("price card carries the market read: why, signal, floor and ceiling, chips, order book, best times", () => {
    const svg = priceCardSvg({
      ...PRICE,
      read: {
        reason: "20% under the 30-day median.",
        signal: { label: "Buy signal", tone: "good", reason: "Under its usual floor." },
        floor: 76_00,
        ceiling: 1_04_00,
        swing: { label: "Some", tone: "neutral", pct: 6 },
        spread: { label: "Wide 20%", tone: "good", gapBps: 2000 },
        competition: { label: "Busy", tone: "watch", near: 6 },
        sellsIn: "~5h",
        book: [{ price: 72_50, quantity: 4, wall: false }, { price: 79_99, quantity: 220, wall: true }],
        bookMore: 930,
        within5: 22,
        bestTimes: "Usually cheapest 4–7 AM, priciest 7–10 PM",
      },
    });
    // The picture keeps the levels and chips; the why, signal, sell time and best times go in the text line (see the price reply test).
    for (const s of ["floor 76s", "ceiling 1g 4s", "Wide 20%"]) expect(svg, s).toContain(s);
  });

  it("price card without history says when the line appears", () => {
    expect(priceCardSvg({ ...PRICE, trend: [], normal: null, change7dBps: null })).toContain("Trend line after 2 hourly prices");
  });

  const DEAL = { name: "Copper Ore", icon: null, tone: "good" as const, speed: "sells fast", buyAt: 54_00, listAt: 89_00, vendor: false, profit: 12_40_00, roiBps: 4200, quantity: 40 };

  it("deals card shows profit, and a shared one shows only prices and percent", () => {
    const mine = dealsCardSvg({ rows: [DEAL], total: 12_40_00, footer: "f" });
    expect(mine).toContain("est. profit");
    expect(mine).toContain("40 × Copper Ore");
    const shared = dealsCardSvg({ rows: [{ ...DEAL, profit: null, quantity: null }], total: null, footer: "f" });
    expect(shared).not.toContain("est. profit");
    expect(shared).not.toContain("40 ×");
    expect(shared).toContain("+42%");
    expect(shared).not.toMatch(/>12<\/tspan>/); // no gold profit
  });

  it("portfolio card with gold hidden shows percents and no coin amounts", () => {
    const base = { cash: 1, inItems: 1, realized: 1, unrealized: 1, realizedBps: 2400, unrealizedBps: -450, more: 0, warning: null, footer: "f" };
    const rows = [{ name: "Copper Bar", icon: null, quantity: 40, listed: 0, worth: 36_00_00, changeBps: 1800 }];
    const full = portfolioCardSvg({ ...base, worth: 12_40_00_00, rows });
    expect(full).toContain("if sold now");
    expect(full).toContain("40 held");
    const hidden = portfolioCardSvg({ ...base, worth: null, cash: null, inItems: null, realized: null, unrealized: null, rows: rows.map((r) => ({ ...r, worth: null })) });
    expect(hidden).toContain("+24%");
    expect(hidden).not.toMatch(/font-size="[\d.]+">[gsc]<\/tspan>/); // no coin units drawn
    expect(hidden).not.toContain("40 held");
  });
});

describe("picture-first replies", () => {
  const clock = new Date("2026-12-20T06:23:00Z");
  let h: DbHandle;
  let env: CommandEnv;
  let seq = 0;
  beforeAll(async () => {
    h = await openMigratedDb("pglite://memory");
    const adapter = new FixtureAdapter();
    await seedFromFixture(h.db, adapter);
    env = {
      db: h.db,
      market: new MarketService(h.db, { adapter }),
      ledger: new Ledger(h.db),
      now: () => clock,
      allowedGuildIds: [],
      allowedUserIds: [],
      defaultCharacter: adapter.data.defaultCharacter,
      icons: new ItemIconCache({ iconUrl: async (id) => iconFor(id) }),
      fetchIcon: fakeFetch,
    };
  });
  afterAll(() => h.close());
  const inv = (name: string, options: Invocation["options"], view?: Invocation["view"]): Invocation => ({ name, options, view, interactionId: `card-${++seq}`, caller: { discordUserId: "card-player", guildId: null } });

  it("/price, /deals and /portfolio lead with one image and one short line", async () => {
    await execute(env, inv("portfolio", {})); // first run adds a welcome card; get it out of the way
    for (const [name, options, file] of [
      ["price", { item: "Copper Bar", quantity: 5 }, "price.png"],
      ["deals", {}, "deals.png"],
      ["portfolio", {}, "portfolio.png"],
    ] as const) {
      const r = await execute(env, inv(name, options));
      expect(r.files?.map((f) => f.name), name).toEqual([file]);
      expect(r.embeds).toHaveLength(1);
      expect(r.embeds[0]!.image).toBe(file);
      expect(r.embeds[0]!.fields ?? []).toHaveLength(0);
      // Short: a line or two, not a wall of fields.
      expect(r.embeds[0]!.description!.split("\n").length, name).toBeLessThanOrEqual(6);
      // A 📋 button opens the full text view.
      expect((r.controls ?? []).flat().some((c) => c.kind === "button" && c.emoji === "📋"), name).toBe(true);
    }
  });

  it("every button has an icon and a word, so it says what it does", async () => {
    for (const [name, options] of [["price", { item: "Copper Bar", quantity: 5 }], ["deals", {}], ["portfolio", {}], ["invest", {}]] as const) {
      const r = await execute(env, inv(name, options));
      const buttons = (r.controls ?? []).flat().filter((c) => c.kind === "button");
      expect(buttons.length, name).toBeGreaterThan(0);
      for (const b of buttons) {
        expect(b.label, `${name} ${b.emoji}`).toBeTruthy();
        expect(b.emoji, `${name} ${b.label}`).toBeTruthy();
      }
    }
    const price = renderText(await execute(env, inv("price", { item: "Copper Bar", quantity: 5 })));
    for (const s of ["[🔄 Refresh]", "[🛒 Bought]", "[📋 Details]", "[📣 Share]"]) expect(price).toContain(s);
  });

  it("/invest leads with a picture, with the full list behind Details", async () => {
    const r = await execute(env, inv("invest", {}));
    expect(r.files?.map((f) => f.name)).toEqual(["invest.png"]);
    expect(r.embeds[0]!.fields ?? []).toHaveLength(0);
    const full = await execute(env, inv("invest", {}, "full"));
    expect(full.embeds[0]!.fields!.length).toBeGreaterThan(3);
  });

  it("no reply repeats a button id (Discord refuses the whole message)", async () => {
    for (const [name, options] of [["price", { item: "Copper Bar", quantity: 5 }], ["deals", {}], ["portfolio", {}]] as const) {
      for (const view of [undefined, "full", "chart", "signals", "depth", "plan"] as const) {
        if (view && view !== "full" && name !== "price") continue;
        const r = await execute(env, inv(name, options, view));
        const ids = (r.controls ?? []).flat().map((c) => c.id);
        expect(new Set(ids).size, `${name} ${view ?? "picture"}`).toBe(ids.length);
      }
    }
  });

  it("the full view still has every number and a button back to the picture", async () => {
    const r = await execute(env, inv("price", { item: "Copper Bar", quantity: 5 }, "full"));
    expect(r.embeds[0]!.fields!.length).toBeGreaterThan(3);
    expect((r.controls ?? []).flat().some((c) => c.kind === "button" && c.emoji === "🖼️")).toBe(true);
  });
});

describe("WoW look", () => {
  it("cards share the bronze frame, and /price lifts it off cropped sections and draws a new one", () => {
    const card = messageCard("No deals", "Try later.", "watch");
    expect(card.match(/<g class="frame">/g)).toHaveLength(1);
    expect(card).toContain(`font-family="${WOW_FONT}"`);
    const board = dashboardSvg([{ title: "Whole", svg: card }, { title: "Cropped", svg: card, cropTop: 50 }], 1);
    expect(board.match(/<g class="frame">/g)).toHaveLength(2);
  });

  it("measures text close to its drawn width", () => {
    expect(textWidth("▲ 12%", 20, true)).toBeGreaterThan(textWidth("12%", 20, true));
    expect(textWidth("Peacebloom", 100, true) / 100).toBeCloseTo(5.38 * 1.12, 0);
  });
});
