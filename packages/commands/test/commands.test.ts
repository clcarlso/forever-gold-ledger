import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { COMMANDS, execute, getPortfolioView, renderText, authorize, autocomplete, type CommandEnv, type Invocation, type Reply } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, MarketService, seedFromFixture } from "@fgl/market";
import { formatMoney } from "@fgl/core";

const snapshotAt = new Date("2026-12-20T06:03:00Z");
let clock = new Date(snapshotAt.getTime() + 20 * 60_000);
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
    allowedGuildIds: ["guild-1"],
    allowedUserIds: [],
    defaultCharacter: adapter.data.defaultCharacter,
    dashboardUrl: "https://dashboard.example/",
  };
});
afterAll(() => h.close());

function inv(name: string, options: Invocation["options"] = {}, opts: { sub?: string; user?: string; id?: string; guild?: string | null } = {}): Invocation {
  return {
    name,
    subcommand: opts.sub,
    options,
    // These tests read the full text view (📋); the picture cards have their own tests.
    view: "full",
    interactionId: opts.id ?? `int-${++seq}`,
    caller: { discordUserId: opts.user ?? "player-1", displayName: "Player", guildId: opts.guild === undefined ? "guild-1" : opts.guild },
  };
}
const text = (r: Reply) => renderText(r);
const failed = (r: Reply) => r.embeds[0]?.title === "Couldn't do that";

describe("command coverage", () => {
  it("defines every P0 command", () => {
    const names = COMMANDS.map((c) => c.name).sort();
    expect(names).toEqual(["alerts", "backtest", "browse", "buy", "character", "craft", "deals", "economy", "help", "invest", "list", "market", "menu", "panel", "ping", "portfolio", "price", "profit", "search", "sell", "settings", "setup", "source", "timing", "undo", "unlist", "watch"]);
    for (const c of COMMANDS) expect(c.ephemeral).toBe(true);
  });
});

describe("authorization", () => {
  it("enforces guild and user allowlists", async () => {
    expect(authorize({ allowedGuildIds: ["g"], allowedUserIds: [] }, { discordUserId: "u", guildId: "other" }).ok).toBe(false);
    expect(authorize({ allowedGuildIds: ["g"], allowedUserIds: [] }, { discordUserId: "u", guildId: null }).ok).toBe(false);
    expect(authorize({ allowedGuildIds: ["g"], allowedUserIds: ["u"] }, { discordUserId: "x", guildId: "g" }).ok).toBe(false);
    expect(authorize({ allowedGuildIds: ["g"], allowedUserIds: ["u"] }, { discordUserId: "u", guildId: "g" }).ok).toBe(true);
    const r = await execute(env, inv("portfolio", {}, { guild: "stranger" }));
    expect(failed(r)).toBe(true);
    expect(r.ephemeral).toBe(true);
  });
});

describe("market commands", () => {
  it("/ping reports provider and freshness", async () => {
    const r = await execute(env, inv("ping"));
    expect(text(r)).toMatch(/fresh/);
  });

  it("/price walks the book and labels market, time and source", async () => {
    const r = await execute(env, inv("price", { item: "Copper Bar", quantity: 55 }));
    const t = text(r);
    expect(t).toContain("**77s 66c** total");
    expect(t).toContain("Normal Horde US");
    expect(t).toContain("Fixture data");
    expect(t).toMatch(/snapshot Dec 20/);
    expect(r.ephemeral).toBe(true);
  });

  it("/price says whether the price is cheap against stored history and attaches a chart", async () => {
    const r = await execute(env, inv("price", { item: "Copper Bar", quantity: 55 }));
    const t = text(r);
    expect(t).toMatch(/Very cheap right now\*\*: \d+% under the 2-day median/);
    expect(t).toContain("Only 1 at 90c.");
    expect(t).toMatch(/📈 Last 2 days\nNormal \*\*1s 86c\*\* · usual/);
    expect(t).toMatch(/📊 Signals\n⏳ \*\*No signal yet\*\*: Needs 4 days of hourly prices/);
    expect(r.embeds[0]!.image).toBe("price-trend.png");
    const png = r.files?.find((f) => f.name === "price-trend.png")?.data;
    expect(png?.subarray(1, 4).toString()).toBe("PNG");
  });

  it("/timing says what it still needs while history is short", async () => {
    const t = text(await execute(env, inv("timing", { item: "Copper Bar" })));
    expect(t).toMatch(/⏰ Best times: Copper Bar/);
    expect(t).toMatch(/Still learning: hours need 5 days of prices/);
    expect(t).toMatch(/Times in America\/Chicago/);
  });

  it("/economy shows the commodity index, gold buying power and health from stored prices", async () => {
    const r = await execute(env, inv("economy"));
    const t = text(r);
    expect(t).toMatch(/📈 Forever Commodity Index: \d+\.\d/);
    expect(t).toMatch(/🪙 (A gold coin buys the same|Gold buys)/);
    expect(t).toMatch(/Still learning: .*more days? for a full week/);
    expect(t).toMatch(/Basket 11 of \d+ raw materials · weighted by gold listed/);
    expect(r.embeds[0]!.image).toBe("economy.png");
    expect(r.files?.find((f) => f.name === "economy.png")?.data.subarray(1, 4).toString()).toBe("PNG");
  });

  it("/price shows order-book depth, spread and competition", async () => {
    const t = text(await execute(env, inv("price", { item: "Copper Bar", quantity: 1 })));
    expect(t).toMatch(/-- 📚 Order book\n` *90c` ▰/);
    expect(t).toContain("🧱 Wall of 200 at 1s 89c");
    expect(t).toMatch(/-- ↔️ Spread\n🟢 \*\*Wide\*\*: cheapest 90c is 52% under typical 1s 86c/);
    expect(t).toMatch(/-- ⚔️ Competition\n🟢 \*\*Quiet\*\*/);
  });

  it("/price asks for a choice on ambiguous names", async () => {
    const bar = text(await execute(env, inv("price", { item: "bar" })));
    expect(bar).toMatch(/Closest match for "bar"; others below/);
    expect(bar).toMatch(/\[↪️ [A-Z][a-z]+ Bar\]/);
    expect(text(await execute(env, inv("price", { item: "coper bar" })))).toMatch(/1 × Copper Bar ==\n_Closest match/);
    expect(text(await execute(env, inv("search", { item: "bar copper", quantity: 3 })))).toMatch(/3 × Copper Bar/);
  });

  it("/deals, /craft opportunities and /invest give recommendations on fresh data", async () => {
    const deals = text(await execute(env, inv("deals", { budget: "10g" })));
    expect(deals).toMatch(/Iron Bar/);
    expect(deals).toMatch(/Buy \*\*\d+\*\* at ≤/);
    // Plain-language tips replace percentages and confidence labels.
    expect(deals).toMatch(/Sells fast|Sells in a day or two|Takes a few days|Slow seller|Instant sale/);
    expect(deals).toMatch(/Safe bet|Decent bet|Risky|Sure thing/);
    expect(deals).not.toMatch(/\d%\)|🟢 high|🟡 medium|🔴 low/);
    const crafts = text(await execute(env, inv("craft", {}, { sub: "opportunities" })));
    expect(crafts).toMatch(/known|eligible/);
    const plan = text(await execute(env, inv("invest", {})));
    expect(plan).toMatch(/Budget\n12g of 15g tracked cash \(3g always kept in reserve\)/);
    expect(plan).toMatch(/still the default 15g starting amount.*\/settings cash/);
    // Prices in plan lines and reasons are in gold/silver/copper, never raw copper.
    expect(plan).not.toMatch(/\d{3,}c\b/);
    const smaller = text(await execute(env, inv("invest", { budget: "10g" })));
    expect(smaller).toMatch(/Investment plan: 10g to invest/);
    expect(smaller).toMatch(/10g of 15g tracked cash \(3g always kept in reserve; 2g more available\)/);
  });

  it("blocks buy recommendations once data is stale", async () => {
    const saved = clock;
    clock = new Date(snapshotAt.getTime() + 3 * 3600_000);
    try {
      for (const r of [await execute(env, inv("deals")), await execute(env, inv("invest")), await execute(env, inv("craft", {}, { sub: "opportunities" }))]) {
        const t = text(r);
        expect(t).toMatch(/stale|disabled/);
        expect(t).not.toMatch(/Buy \*\*\d+\*\* at ≤/);
      }
      // Quotes still work, with a warning.
      expect(text(await execute(env, inv("price", { item: "2840", quantity: 1 })))).toMatch(/⚠/);
    } finally {
      clock = saved;
    }
  });

  it("autocompletes items and recipes", async () => {
    const items = await autocomplete(env, "item", "copp");
    expect(items[0]).toEqual({ name: "Copper Bar (2840)", value: "2840" });
    const recipes = await autocomplete(env, "recipe", "bronze");
    expect(recipes[0]?.value).toBe("1003");
  });
});

describe("buy → craft → list → sell cycle reconciles across Discord and the dashboard", () => {
  const user = "cycle-user";
  it("runs the full cycle", async () => {
    const run = async (name: string, options: Invocation["options"], sub?: string) => {
      const r = await execute(env, inv(name, options, { user, sub }));
      expect(failed(r), text(r)).toBe(false);
      return text(r);
    };
    await run("buy", { item: "Copper Bar", quantity: 13, price: "1s 35c" });
    await run("buy", { item: "Tin Bar", quantity: 13, price: "2s30c" });
    expect(await run("craft", { recipe: "Smelt Bronze", crafts: 13 }, "record")).toMatch(/Made \*\*26 Bronze Bar\*\*: cost basis 47s 45c/);
    expect(await run("list", { item: "Bronze Bar", quantity: 20, price: "2s 39c", deposit: "12c" })).toMatch(/This is not a sale/);
    expect(await run("sell", { item: "Bronze Bar", quantity: 12, price: "2s 39c" })).toMatch(/AH fee 1s 44c · net 27s 24c/);
    await run("unlist", { listing: (await env.ledger.listings((await env.ledger.getUserByDiscordId(user))!.id))[0]!.id, reason: "expired" });

    const discord = text(await execute(env, inv("portfolio", {}, { user })));
    const view = await getPortfolioView(env, user);
    expect(view.reconciliation).toEqual({ ok: true, issues: [] });
    // The dashboard view and the Discord reply show the same balances.
    expect(discord).toContain(`Cash\n${formatMoney(view.portfolio.cash)}`);
    expect(discord).toContain(`Realized profit\n**${formatMoney(view.portfolio.realized.pnl)}**`);
    expect(view.portfolio.cash).toBe(150_000 - 1_755 - 2_990 - 12 + 2_724 + 7);
    expect(view.portfolio.realized.pnl).toBe(2_724 - 2_190 - 5);
    expect(view.portfolio.positions).toEqual([expect.objectContaining({ name: "Bronze Bar", quantity: 14, listedQuantity: 0 })]);

    const profit = await run("profit", {});
    expect(profit).toContain(formatMoney(view.portfolio.realized.pnl));
  });

  it("does not double-record a retried interaction", async () => {
    const before = (await getPortfolioView(env, user)).portfolio.cash;
    const a = await execute(env, inv("buy", { item: "Copper Bar", quantity: 1, price: "1s" }, { user, id: "retry-me" }));
    const b = await execute(env, inv("buy", { item: "Copper Bar", quantity: 1, price: "1s" }, { user, id: "retry-me" }));
    expect(text(b)).toMatch(/already recorded/);
    expect(text(a)).not.toMatch(/already recorded/);
    expect((await getPortfolioView(env, user)).portfolio.cash).toBe(before - 100);
  });

  it("explains insufficient stock and writes nothing", async () => {
    const r = await execute(env, inv("sell", { item: "Bronze Bar", quantity: 500, price: "1g" }, { user }));
    expect(text(r)).toMatch(/Nothing was recorded/);
    const c = await execute(env, inv("craft", { recipe: "Azure Skyforged Wristguards" }, { user, sub: "record" }));
    expect(text(c)).toMatch(/need 5, have/);
  });

  it("/undo reverses the latest transaction", async () => {
    const r = await execute(env, inv("undo", {}, { user }));
    expect(text(r)).toMatch(/Undid transaction/);
    expect((await getPortfolioView(env, user)).reconciliation.ok).toBe(true);
  });

  it("rejects bad money input", async () => {
    expect(text(await execute(env, inv("buy", { item: "Copper Bar", quantity: 1, price: "lots" }, { user })))).toMatch(/Could not read/);
  });
});

describe("/settings", () => {
  it("updates assumptions, cash and known recipes", async () => {
    const user = "settings-user";
    expect(text(await execute(env, inv("settings", {}, { user, sub: "view" })))).toMatch(/Reserve 20.0%/);
    const set = text(await execute(env, inv("settings", { reserve: 30, target_roi: 15, blacksmithing: 160, timezone: "America/New_York" }, { user, sub: "set" })));
    expect(set).toMatch(/Reserve 30.0%/);
    expect(set).toMatch(/blacksmithing 160/);
    expect(set).toMatch(/America\/New_York/);
    expect(text(await execute(env, inv("settings", { timezone: "Mars/Olympus" }, { user, sub: "set" })))).toMatch(/not a valid IANA/);
    expect(text(await execute(env, inv("settings", { amount: "14g 20s" }, { user, sub: "cash" })))).toMatch(/Tracked cash is now 14g 20s/);
    expect(text(await execute(env, inv("settings", { recipe: "Brass Knuckles" }, { user, sub: "learn" })))).toMatch(/Brass Knuckles/);
  });
});
