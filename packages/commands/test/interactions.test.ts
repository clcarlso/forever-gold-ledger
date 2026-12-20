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
    expect(ids(menu)).toEqual(expect.arrayContaining([cid("s"), cid("m", "deals"), cid("m", "portfolio"), cid("m", "craft", "opportunities")]));
    const search = await execute(env, { name: "search", options: {}, interactionId: "s1", caller });
    expect(search.modal?.title).toBe("Find an item");
  });

  it("a menu button runs its view; it cannot run commands that record trades", async () => {
    expect(renderText(await interact(env, ev(cid("m", "deals"))))).toMatch(/deals/);
    expect(renderText(await interact(env, ev(cid("m", "buy"))))).toMatch(/older version/);
  });

  it("a search with several matches offers a pick list, and picking shows the price", async () => {
    const found = await interact(env, ev(cid("sF"), { fields: { query: "bar", quantity: "20" } }));
    const select = found.controls?.[0]?.[0];
    expect(select?.kind).toBe("select");
    expect(select?.id).toBe(cid("pk", 20));
    const picked = await interact(env, ev(cid("pk", 20), { values: ["2840"] }));
    expect(renderText(picked)).toMatch(/20 × Copper Bar/);
    expect(ids(picked)).toContain(cid("pr", 2840, 20));
    expect(ids(picked)).toContain(cid("tm", 2840, 20));
  });

  it("the Best times button opens the timing card, which links back to the price", async () => {
    expect(responseMode("tm")).toBe("update");
    const r = await interact(env, ev(cid("tm", 2840, 20)));
    expect(renderText(r)).toMatch(/Best times: Copper Bar/);
    expect(ids(r)).toContain(cid("pr", 2840, 20));
  });

  it("a search with no match says so and offers to search again", async () => {
    const r = await interact(env, ev(cid("sF"), { fields: { query: "zzzz" } }));
    expect(renderText(r)).toMatch(/No item matches/);
    expect(ids(r)).toContain(cid("s"));
  });
});

describe("price card", () => {
  it("changes quantity through a form and records a buy prefilled from the quote", async () => {
    const form = formFor(cid("pq", 2840, 5));
    expect(form?.fields[0]).toMatchObject({ id: "quantity", value: "5" });
    const r = await interact(env, ev(form!.id, { fields: { quantity: "55" } }));
    expect(renderText(r)).toContain("**77s 66c** total");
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
    expect(renderText(r)).toMatch(/from \*\*1g\*\* to spend/);
    expect(ids(r)).toContain(cid("dr", 10_000));
  });

  it("portfolio offers sell and list menus for what you hold", async () => {
    const p = await interact(env, ev(cid("po")));
    const menus = (p.controls ?? []).map((row) => row[0]).filter((c) => c?.kind === "select").map((c) => c!.id);
    expect(menus).toEqual([cid("sp"), cid("lp")]);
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

    expect(ids(await execute(env, { name: "help", options: { command: "search" }, interactionId: "h2", caller }))).toContain(cid("s"));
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
