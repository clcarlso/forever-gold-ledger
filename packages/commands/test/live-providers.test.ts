import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute, getPortfolioView, renderText, type CommandEnv } from "@fgl/commands";
import { openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { AhledgerProvider, FixtureAdapter, MarketService, seedFromFixture } from "@fgl/market";

// Synthetic AHledger answers in the documented formats (not captured responses).
const snapshotAt = new Date("2026-12-20T06:03:00Z");
const clock = new Date(snapshotAt.getTime() + 20 * 60_000);
const t = Math.floor(clock.getTime() / 1000) - 300;
const table = [`AHL1|forever.normal.horde.us|${t}|2`, "2840:180:150:420:185:190:140:230:1235", "3575:410:395:60:430:430:300:520:200"].join("\n");

let h: DbHandle;
let env: CommandEnv;
let calls = 0;
beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  const adapter = new FixtureAdapter();
  await seedFromFixture(h.db, adapter);
  const fetchImpl = (async (url: string | URL) => {
    calls++;
    const u = String(url);
    if (u.includes("/v1/pricetable/forever.normal.horde.us")) return new Response(table, { headers: { "cache-control": "max-age=60" } });
    if (u.includes("/v1/prices/forever.normal.horde.us/2840"))
      return new Response(JSON.stringify({ observedAt: new Date(clock.getTime() - 300_000).toISOString(), minBuyout: 150, median: 180, quantity: 420, median7d: 185, attribution: { url: "https://ahledger.com/item/2840" } }));
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  env = {
    db: h.db,
    market: new MarketService(h.db, { adapter, liveProviders: [new AhledgerProvider({ now: () => clock, fetch: fetchImpl })] }),
    ledger: new Ledger(h.db),
    now: () => clock,
    allowedGuildIds: [],
    allowedUserIds: [],
    defaultCharacter: adapter.data.defaultCharacter,
  };
});
afterAll(() => h.close());

const run = (name: string, options = {}, sub?: string) =>
  execute(env, { name, subcommand: sub, options, view: "full", interactionId: `i-${Math.random()}`, caller: { discordUserId: "u1", guildId: "g" } }).then(renderText);

describe("commands with AHledger as a live provider", () => {
  it("/price lists every source, cross-checks them and credits AHledger with a link", async () => {
    const out = await run("price", { item: "Copper Bar", quantity: 55 });
    expect(out).toContain("**77s 66c** total"); // still walks the stored book
    expect(out).toMatch(/-- Sources\n.*AHledger\*\*: lowest 1s 50c \(420 listed\) · typical 1s 85c/s);
    expect(out).toMatch(/Fixture data.*: lowest 90c/);
    expect(out).toMatch(/-- Cross-check\nFreshest reliable source: AHledger. Only one independent source/); // the fixture is not a real source
    expect(out).toContain("[Prices from AHledger](https://ahledger.com/item/2840)");
  });

  it("/deals uses AHledger's 7-day median and sales estimate, with credit", async () => {
    const out = await run("deals", { budget: "10g" });
    expect(out).toMatch(/Iron Bar/);
    expect(out).toContain("[Prices from AHledger](https://ahledger.com/)");
  });

  it("/ping and /market show each provider and whether it is stored", async () => {
    const out = await run("ping");
    expect(out).toMatch(/AHledger\*\* · live \(not stored\)/);
    expect(out).toMatch(/Fixture data.*\*\* · snapshot \(stored\)/);
  });

  it("the dashboard view carries the AHledger credit for valuations", async () => {
    const view = await getPortfolioView(env, "u1");
    expect(view.credits).toEqual([{ text: "Prices from AHledger", url: "https://ahledger.com/", nofollow: true }]);
  });

  it("reuses the 60-second cache instead of calling again", async () => {
    const before = calls;
    await run("deals");
    await run("invest");
    expect(calls).toBe(before);
  });
});
