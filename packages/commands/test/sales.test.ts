import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute, renderText, type CommandEnv, type Invocation } from "@fgl/commands";
import { marketSales, openMigratedDb, sourceSnapshots, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { NORMAL_HORDE_US } from "@fgl/core";
import { FixtureAdapter, MarketService, ensureMarket, ingestSnapshot, latestSnapshot, marketIdentity, seedFromFixture } from "@fgl/market";

const COPPER_BAR = 2840;
let h: DbHandle;
let env: CommandEnv;
let clock: Date;
let n = 0;
const inv = (name: string, options: Invocation["options"]): Invocation => ({ name, options, view: "full", interactionId: `s-${++n}`, caller: { discordUserId: "seller", guildId: "guild-1" } });

beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  const adapter = new FixtureAdapter();
  await seedFromFixture(h.db, adapter);
  const market = await ensureMarket(h.db, NORMAL_HORDE_US);
  const first = (await latestSnapshot(h.db, market.id))!;
  const base = await adapter.fetchSnapshot(marketIdentity(market));
  // Eight more hourly scans: every hour 3 Copper Bars are bought from the cheapest stack.
  let bought = 0;
  for (let hr = 1; hr <= 8; hr++) {
    bought += 3;
    const at = new Date(first.observedAt.getTime() + hr * 3_600_000);
    let left = bought;
    const listings = base.listings
      .filter((l) => l.itemId !== COPPER_BAR || l.unitPrice === null || (left -= 0) >= 0)
      .map((l) => {
        if (l.itemId !== COPPER_BAR || l.unitPrice === null || left <= 0) return l;
        const take = Math.min(left, l.quantity - 1);
        left -= take;
        return { ...l, quantity: l.quantity - take };
      });
    const r = await ingestSnapshot(h.db, market, { ...base, listings, observedAt: at, fetchedAt: at }, 30);
    expect(r.sales?.skipped).toBeUndefined();
  }
  clock = new Date(first.observedAt.getTime() + 8 * 3_600_000 + 10 * 60_000);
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

describe("estimated sales", () => {
  it("stores what sold between hourly scans", async () => {
    const rows = (await h.db.select().from(marketSales)).filter((r) => r.itemId === COPPER_BAR);
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => r.soldQuantity === 3)).toBe(true);
    const compared = await h.db.select().from(sourceSnapshots);
    expect(compared.filter((s) => s.salesIntervalMinutes === 60)).toHaveLength(8);
  });

  it("/price leads with sales per day and labels it an estimate", async () => {
    const t = renderText(await execute(env, inv("price", { item: "Copper Bar", quantity: 55 })));
    expect(t).toContain("🛒 **~72 sold/day**");
    expect(t).toContain("Sales (estimate)");
    expect(t).toMatch(/~72\/day\*\* over 8 hours/);
    expect(t).toContain("🟠 **Slow** (liquidity 29/100) · 359 listed = ~5 days of sales");
    expect(t).toContain("Your 55 sell in **~18 hours** if cheapest, ~6 days behind everyone listed now");
    expect(t).toContain("Cancels count too");
  });

  it("says it is still counting for an item with too little history", async () => {
    const fresh = await openMigratedDb("pglite://memory");
    const adapter = new FixtureAdapter();
    await seedFromFixture(fresh.db, adapter);
    const t = renderText(await execute({ ...env, db: fresh.db, market: new MarketService(fresh.db, { adapter }), ledger: new Ledger(fresh.db) }, inv("price", { item: "Copper Bar" })));
    expect(t).toContain("Sales per day: counting");
    expect(t).toContain("Counting starts once two hourly scans");
    await fresh.close();
  });
});
