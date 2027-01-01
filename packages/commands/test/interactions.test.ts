import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cid, execute, formFor, interact, parseCid, renderText, responseMode, type CommandEnv, type ComponentEvent, type Reply } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, MarketService, seedFromFixture } from "@fgl/market";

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
    allowedGuildIds: ["guild-1"],
    allowedUserIds: [],
    defaultCharacter: adapter.data.defaultCharacter,
  };
});
afterAll(() => h.close());

const caller = { discordUserId: "clicker", displayName: "Clicker", guildId: "guild-1" };
const ev = (customId: string, extra: Partial<ComponentEvent> = {}): ComponentEvent => ({ customId, interactionId: `c-${++seq}`, caller, ...extra });
const ids = (r: Reply) => (r.controls ?? []).flat().map((c) => c.id);

describe("interaction ids", () => {
  it("round-trip and fit Discord's 100-character limit", () => {
    expect(parseCid(cid("b", 2840, 55, 142))).toEqual({ action: "b", args: ["2840", "55", "142"] });
    expect(parseCid("someone-else:x")).toBeNull();
    expect(cid("pr", "9".repeat(200)).length).toBe(100);
    expect(responseMode("s")).toBe("form");
    expect(responseMode("pr")).toBe("update");
    expect(responseMode("bF")).toBe("new");
  });
});

describe("menu and search", () => {
  it("/menu shows buttons for every view and /search opens a form", async () => {
    const menu = await execute(env, { name: "menu", options: {}, interactionId: "m1", caller });
    expect(ids(menu)).toEqual(expect.arrayContaining([cid("m", "deals"), cid("hm", "more")]));
    expect(ids(menu)).not.toContain(cid("s"));
    const search = await execute(env, { name: "search", options: {}, interactionId: "s1", caller });
    expect(search.modal?.title).toBe("Find an item");
  });

  it("a menu button runs its view; it cannot run commands that record trades", async () => {
    expect(renderText(await interact(env, ev(cid("m", "deals"))))).toMatch(/deals/);
    expect(renderText(await interact(env, ev(cid("m", "buy"))))).toMatch(/older version/);
  });

  it("a search answers with the closest item and offers the other matches as buttons", async () => {
    const found = await interact(env, ev(cid("sF"), { fields: { query: "copper bar", quantity: "20" } }));
    expect(renderText(found)).toMatch(/20 × Copper Bar/);
    expect(ids(found)).toContain(cid("pr", 2840, 20));
    expect(ids(found)).toContain(cid("tm", 2840, 20));
    const vague = await interact(env, ev(cid("sF"), { fields: { query: "bar", quantity: "20" } }));
    expect((vague.controls?.[0] ?? []).every((c) => c.kind === "button" && c.id.startsWith("fgl:pr:"))).toBe(true);
    // Old pick lists in earlier messages still work.
    expect(renderText(await interact(env, ev(cid("pk", 20), { values: ["2840"] })))).toMatch(/20 × Copper Bar/);
  });

  it("the Best times button opens the timing card, which links back to the price", async () => {
    expect(responseMode("tm")).toBe("update");
    const r = await interact(env, ev(cid("tm", 2840, 20)));
    expect(renderText(r)).toMatch(/Best times: Copper Bar/);
    expect(ids(r)).toContain(cid("pr", 2840, 20));
  });

  it("a search with no match says so and offers Browse, not another search", async () => {
    const r = await interact(env, ev(cid("sF"), { fields: { query: "zzzz" } }));
    expect(renderText(r)).toMatch(/No item matches/);
    expect(ids(r)).toEqual([cid("hm")]);
  });
});

describe("price card", () => {
  it("changes quantity through a form and records a buy prefilled from the quote", async () => {
    const form = formFor(cid("pq", 2840, 5));
    expect(form?.fields[0]).toMatchObject({ id: "quantity", value: "5" });
    const r = await interact(env, ev(form!.id, { fields: { quantity: "55" } }));
    expect(renderText(r)).toContain("55 × Copper Bar: from **90c**, **77s 66c** total");
    const buyId = ids(r).find((i) => i.startsWith("fgl:b:"))!;
    const buyForm = formFor(buyId)!;
    expect(buyForm.fields.map((i) => (i.kind === "text" ? i.value : undefined))).toEqual(["55", "1s 42c", undefined]);
    const bought = await interact(env, ev(buyForm.id, { fields: { quantity: "55", price: "1s 42c", notes: "" } }));
    expect(renderText(bought)).toMatch(/Bought 55 × Copper Bar/);
  });

  it("explains a quantity that is not a number", async () => {
    expect(renderText(await interact(env, ev(cid("pqF", 2840), { fields: { quantity: "lots" } })))).toMatch(/whole number/);
  });
});

describe("deals and portfolio", () => {
  it("records a deal picked from the menu, once per submission", async () => {
    const deals = await interact(env, ev(cid("m", "deals")));
    const select = deals.controls?.[0]?.[0];
    expect(select?.kind === "select" && select.id).toBe(cid("db"));
    const value = select?.kind === "select" ? select.options[0]!.value : "";
    const form = formFor(cid("db"), [value])!;
    expect(form.title).toBe("Record a purchase");
    const submit = ev(form.id, { fields: { quantity: (form.fields[0] as { value?: string }).value!, price: (form.fields[1] as { value?: string }).value! } });
    expect(renderText(await interact(env, submit))).toMatch(/🛒 Bought/);
    expect(renderText(await interact(env, submit))).toMatch(/already recorded/);
  });

  it("changes the deals budget through a form", async () => {
    const r = await interact(env, ev(cid("dBF"), { fields: { budget: "1g" } }));
    expect(r.files?.map((f) => f.name)).toEqual(["deals.png"]);
    expect(ids(r)).toContain(cid("dr", 10_000));
  });

  it("portfolio offers sell and list menus for what you hold", async () => {
    const p = await interact(env, ev(cid("po")));
    const menus = (p.controls ?? []).map((row) => row[0]).filter((c) => c?.kind === "select").map((c) => c!.id);
    expect(menus).toEqual([cid("sp"), cid("lp"), cid("io")]);
    const sellForm = formFor(cid("sp"), ["2840:10:0"])!;
    expect(sellForm.fields.map((i) => (i.kind === "text" ? i.value : undefined))).toEqual(["10", undefined]);
    const listed = await interact(env, ev(formFor(cid("lp"), ["2840:10:0"])!.id, { fields: { quantity: "10", price: "2s", deposit: "" } }));
    expect(renderText(listed)).toMatch(/Listed 10 × Copper Bar/);
    const sold = await interact(env, ev(sellForm.id, { fields: { quantity: "10", price: "2s" } }));
    expect(renderText(sold)).toMatch(/Sold 10 × Copper Bar/);
  });

  it("refuses clicks from outside the allowed server", async () => {
    const r = await interact(env, { ...ev(cid("po")), caller: { ...caller, guildId: "elsewhere" } });
    expect(r.embeds[0]?.title).toBe("Couldn't do that");
  });
});

describe("help card", () => {
  it("has an entry, example and card for every command", async () => {
    const { COMMANDS, HELP, helpEntry } = await import("@fgl/commands");
    for (const c of COMMANDS) {
      const keys = c.name === "craft" ? (c.subcommands ?? []).map((s) => `craft ${s.name}`) : [c.name];
      for (const k of keys) {
        const e = helpEntry(k);
        expect(e?.key, k).toBe(k);
        expect(e!.example.startsWith(`/${k}`), k).toBe(true);
      }
    }
    expect(HELP.length).toBe(COMMANDS.length + 1);
  });

  it("/help lists one example per command, and a picked command shows its card with Try it", async () => {
    const overview = await execute(env, { name: "help", options: {}, interactionId: "h1", caller });
    const text = renderText(overview);
    expect(text).toContain("/deals budget:5g");
    expect(text).toContain("/buy item:Copper Bar quantity:20 price:1s 40c");
    const picker = overview.controls?.[0]?.[0];
    expect(picker).toMatchObject({ kind: "select", id: cid("h") });

    const card = await interact(env, ev(cid("h"), { values: ["deals"] }));
    expect(renderText(card)).toMatch(/\/deals/);
    expect(ids(card)).toContain(cid("m", "deals"));
    expect(renderText(await interact(env, ev(cid("m", "deals"))))).toMatch(/deals/);

    expect(ids(await execute(env, { name: "help", options: { command: "search" }, interactionId: "h2", caller }))).not.toContain(cid("s"));
    expect(renderText(await interact(env, ev(cid("h"))))).toMatch(/How to use/);
    expect(responseMode("h")).toBe("update");
  });

  it("Try it never records a trade directly", async () => {
    const { HELP } = await import("@fgl/commands");
    for (const e of HELP) {
      if (!e.tryIt) continue;
      const p = parseCid(e.tryIt.id)!;
      expect(["m", "s"]).toContain(p.action);
    }
    expect(renderText(await interact(env, ev(cid("m", "ping"))))).toMatch(/Pong/);
  });
});

describe("share to channel", () => {
  const text = (r: Reply) => renderText(r);

  it("price, deals and portfolio replies each have a Share button", async () => {
    expect(ids(await interact(env, ev(cid("pr", 2840, 5))))).toContain(cid("sh", "p", 2840, 5));
    expect(ids(await interact(env, ev(cid("dBF"), { fields: { budget: "1g" } })))).toContain(cid("sh", "d", 10_000));
    expect(ids(await interact(env, ev(cid("po"))))).toContain(cid("shO"));
    expect(responseMode("sh")).toBe("share");
  });

  it("a shared price is public, has no buttons and says who shared it", async () => {
    const r = await interact(env, ev(cid("sh", "p", 2840, 5)));
    expect(r.ephemeral).toBe(false);
    expect(r.controls).toBeUndefined();
    expect(r.links).toBeUndefined();
    expect(r.embeds[0]?.description).toMatch(/5 × Copper Bar: from \*\*/);
    expect(r.embeds[0]?.footer).toMatch(/^📣 Shared by Clicker/);
    // The picture card goes with the copy.
    expect(r.files?.map((f) => f.name)).toEqual(["price.png"]);
    expect(r.embeds[0]?.image).toBe("price.png");
  });

  it("shared deals leave out the player's budget and reserve", async () => {
    const mine = await interact(env, ev(cid("dBF"), { fields: { budget: "1g" } }));

    const shared = await interact(env, ev(cid("sh", "d", 10_000)));
    expect(shared.ephemeral).toBe(false);
    expect(text(shared)).not.toMatch(/to spend|kept in reserve|fits within|from \*\*/);
    // Prices only: no quantities, totals or gold profit (the card drops them too, see card.test.ts).
    expect(text(shared)).not.toMatch(/[+-]\d+[gsc]/);
    expect(shared.files?.map((f) => f.name)).toEqual(["deals.png"]);

    // The full text view (📋) still has every number, and its shared copy still hides the budget.
    const full = await execute(env, { name: "deals", options: { budget: "1g" }, view: "full", share: "safe", interactionId: "full-share", caller });
    expect(renderText(full)).not.toMatch(/Buy \*\*\d|total\)|est\. profit|📈 \*\*[+-]/);
    expect(renderText(full)).toMatch(/🛒 Buy at ≤ \*\*/);
  });

  it("portfolio asks first, and hides gold unless the player picks Show everything", async () => {
    const owner = { ...caller, discordUserId: "sharer", displayName: "Sharer" };
    const as = (id: string, extra: Partial<ComponentEvent> = {}) => interact(env, { ...ev(id, extra), caller: owner });
    await as(formFor(cid("b", 2840, 10, 140))!.id, { fields: { quantity: "10", price: "1s 40c", notes: "" } });

    const choice = await as(cid("shO"));
    expect(choice.ephemeral).toBe(true);
    expect(ids(choice)).toEqual([cid("sh", "o", "h"), cid("sh", "o", "f")]);

    const hidden = await as(cid("sh", "o", "h"));
    expect(hidden.ephemeral).toBe(false);
    expect(text(hidden)).toContain("Gold amounts are hidden");
    expect(text(hidden)).not.toMatch(/\d+[gsc]\b/); // no gold, silver or copper amounts anywhere
    expect(text(hidden)).not.toMatch(/[Cc]ash/);
    expect(hidden.files?.map((f) => f.name)).toEqual(["portfolio.png"]);

    const full = await as(cid("sh", "o", "f"));
    expect(full.ephemeral).toBe(false);
    expect(text(full)).toMatch(/Cash \*\*/);
    expect(full.controls).toBeUndefined();
  });

  it("every other market screen has a Share button that posts a public copy", async () => {
    for (const [name, subcommand, options, id] of [
      ["market", undefined, {}, cid("sh", "market")],
      ["economy", undefined, {}, cid("sh", "economy")],
      ["timing", undefined, { item: "Copper Bar" }, cid("sh", "timing", 2840)],
      ["craft", "opportunities", { crafts: 2 }, cid("sh", "crafts", 2)],
      ["backtest", undefined, { days: 7, budget: "3g" }, cid("sh", "backtest", 7, 30_000)],
    ] as const) {
      const mine = await execute(env, { name, subcommand, options, interactionId: `every-${++seq}`, caller });
      // The sample data has too little history for best times, so there is nothing to offer yet.
      if (name !== "timing") expect(ids(mine), name).toContain(id);
      for (const row of mine.controls!) expect(row.length).toBeLessThanOrEqual(5);
      const copy = await interact(env, ev(id));
      expect(copy.ephemeral, name).toBe(false);
      expect(copy.controls).toBeUndefined();
      expect(copy.embeds[0]?.footer).toMatch(/^📣 Shared by Clicker/);
      expect(text(copy)).not.toMatch(/Providers|owned|of your stock|up to 3g/);
      if (name === "backtest") expect(text(copy)).not.toMatch(/[+-]\d+[gsc]\b|spent/);
    }
  });

  it("the plan and profit ask first, and hide gold unless the player picks Show everything", async () => {
    const owner = { ...caller, discordUserId: "planner", displayName: "Planner" };
    const as = (id: string, extra: Partial<ComponentEvent> = {}) => interact(env, { ...ev(id, extra), caller: owner });
    const noGold = /\d+[gsc]\b/;

    const plan = await execute(env, { name: "invest", options: { horizon: 24 }, interactionId: "plan-1", caller: owner });
    expect(ids(plan)).toContain(cid("shO", "plan", 0, 24));
    // Details keeps the hours even when no budget was typed.
    expect(ids(plan)).toContain(cid("v", "i", 0, 24));
    expect(ids(await as(cid("shO", "plan", 0, 24)))).toEqual([cid("sh", "plan", "h", 0, 24), cid("sh", "plan", "f", 0, 24)]);
    const hidden = await as(cid("sh", "plan", "h", 0, 24));
    expect(hidden.ephemeral).toBe(false);
    expect(hidden.files?.map((f) => f.name)).toEqual(["invest.png"]);
    expect(text(hidden)).not.toMatch(noGold);
    expect(text(await as(cid("sh", "plan", "f", 0, 24)))).toMatch(/Spend \*\*/);

    await as(cid("bF", 2840), { fields: { quantity: "10", price: "1s 40c", notes: "" } });
    await as(cid("slF", 2840), { fields: { quantity: "10", price: "3s" } });
    const mine = await as(cid("m", "profit"));
    expect(ids(mine)).toContain(cid("shO", "profit", 7));
    const safe = await as(cid("sh", "profit", "h", 7));
    expect(safe.ephemeral).toBe(false);
    expect(text(safe)).toMatch(/last 7 days: \+\d+%/);
    expect(text(safe)).not.toMatch(noGold);
    expect(text(await as(cid("sh", "profit", "f", 7)))).toMatch(/proceeds 28s 50c/);
    expect((await as(cid("sh", "profit", "x", 7))).ephemeral).toBe(true);
    expect((await as(cid("shO", "constructor"))).ephemeral).toBe(true);
  });

  it("a share that fails stays private", async () => {
    const r = await interact(env, ev(cid("sh", "p", 999_999_999, 1)));
    expect(r.ephemeral).toBe(true);
    const outsider = await interact(env, { ...ev(cid("sh", "p", 2840, 1)), caller: { ...caller, guildId: "elsewhere" } });
    expect(outsider.ephemeral).toBe(true);
  });
});
