import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute, renderText, type CommandEnv, type Invocation } from "@fgl/commands";
import { NORMAL_HORDE_US } from "@fgl/core";
import { items, marketPrices, openMigratedDb, sourceSnapshots, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, MarketService, ensureMarket, latestSnapshot, seedFromFixture } from "@fgl/market";

const H = 3_600_000;
let h: DbHandle;
let env: CommandEnv;
let seq = 0;

/** Hourly stored prices for two test items over five days before the fixture snapshot. */
async function seedHistory(): Promise<void> {
  const market = await ensureMarket(h.db, NORMAL_HORDE_US);
  const newest = (await latestSnapshot(h.db, market.id))!;
  await h.db.insert(items).values([
    { id: 990001, name: "Bouncy Ore", category: "trade-goods" },
    { id: 990002, name: "Sinking Ore", category: "trade-goods" },
  ]);
  const hours = 24 * 5;
  for (let i = hours; i >= 1; i--) {
    const at = new Date(newest.observedAt.getTime() - i * H);
    const [snap] = await h.db
      .insert(sourceSnapshots)
      .values({ provider: "test-history", marketId: market.id, observedAt: at, fetchedAt: at, schemaVersion: 1, kind: "aggregate", expiresAt: new Date(at.getTime() + 30 * 86_400_000) })
      .returning({ id: sourceSnapshots.id });
    const hourIndex = hours - i;
    // Bouncy Ore dips to half price once a day and recovers the next hour; Sinking Ore dips on day 2 and stays down.
    const bouncy = hourIndex % 24 === 0 && hourIndex > 0 ? 5_000 : 10_000;
    const sinking = hourIndex < 48 ? 10_000 : hourIndex === 48 ? 5_000 : 4_000;
    await h.db.insert(marketPrices).values([
      { snapshotId: snap!.id, itemId: 990001, minUnitPriceCopper: bouncy, totalQuantity: 200, listingCount: 20 },
      { snapshotId: snap!.id, itemId: 990002, minUnitPriceCopper: sinking, totalQuantity: 200, listingCount: 20 },
    ]);
  }
}

beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  const adapter = new FixtureAdapter();
  await seedFromFixture(h.db, adapter);
  await seedHistory();
  const snapshotAt = (await latestSnapshot(h.db, (await ensureMarket(h.db, NORMAL_HORDE_US)).id))!.observedAt;
  env = {
    db: h.db,
    market: new MarketService(h.db, { adapter }),
    ledger: new Ledger(h.db),
    now: () => new Date(snapshotAt.getTime() + 20 * 60_000),
    allowedGuildIds: ["guild-1"],
    allowedUserIds: [],
    defaultCharacter: adapter.data.defaultCharacter,
  };
});
afterAll(() => h.close());

const inv = (options: Invocation["options"] = {}): Invocation => ({
  name: "backtest",
  options,
  interactionId: `bt-${++seq}`,
  caller: { discordUserId: "player-1", displayName: "Player", guildId: "guild-1" },
});

describe("/backtest", () => {
  it("replays /deals over stored prices and reports what sold and what it made", async () => {
    const r = await execute(env, inv({ budget: "100g" }));
    const t = renderText(r);
    expect(r.ephemeral).toBe(true);
    expect(t).toContain("/deals track record · last 30 days");
    expect(t).toMatch(/days replayed/);
    expect(t).toMatch(/✅ \*\*\d+\*\* sold · ❌ \*\*\d+\*\* didn't/);
    expect(t).toMatch(/✅ Bouncy Ore · .* · \*\*\+[^*]+\*\* · sold in 1h/);
    expect(t).toMatch(/❌ Sinking Ore · .* · \*\*-[^*]+\*\* · never hit the price/);
    expect(t).toContain("How this works");
    expect(t).toMatch(/up to 100g each/);
  });

  it("says when there is too little history", async () => {
    const t = renderText(await execute(env, inv({ days: 2, budget: "100g" })));
    expect(t).toMatch(/Too early to judge|Only \d+ hours? of prices stored/);
  });
});
