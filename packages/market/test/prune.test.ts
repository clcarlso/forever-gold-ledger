import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { NORMAL_HORDE_US } from "@fgl/core";
import { marketListings, openMigratedDb, sourceSnapshots, type DbHandle } from "@fgl/db";
import { FixtureAdapter, MarketService, ensureMarket, getHistory, ingestSnapshot, latestSnapshot, marketIdentity, pruneOldListings, seedFromFixture } from "@fgl/market";

let h: DbHandle;
beforeAll(async () => {
  h = await openMigratedDb("pglite://memory");
  await seedFromFixture(h.db, new FixtureAdapter());
});
afterAll(() => h.close());

describe("pruneOldListings", () => {
  it("keeps a day of listings and every hourly price point", async () => {
    const market = await ensureMarket(h.db, NORMAL_HORDE_US);
    const first = (await latestSnapshot(h.db, market.id))!;
    const adapter = new FixtureAdapter();
    const snap = await adapter.fetchSnapshot(marketIdentity(market));
    const laterAt = new Date(first.observedAt.getTime() + 30 * 3_600_000);
    await ingestSnapshot(h.db, market, { ...snap, observedAt: laterAt, fetchedAt: laterAt }, 30);
    const second = (await latestSnapshot(h.db, market.id))!;
    expect(second.id).not.toBe(first.id);

    const since = new Date(first.observedAt.getTime() - 3 * 86_400_000);
    const until = new Date(laterAt.getTime() + 1);
    const before = (await getHistory(h.db, market.id, [2840], since, until)).get(2840)!.length;

    expect(await pruneOldListings(h.db, new Date(laterAt.getTime() + 3_600_000))).toBe(1);
    expect(await h.db.select().from(marketListings).where(eq(marketListings.snapshotId, first.id))).toHaveLength(0);
    expect((await h.db.select().from(marketListings).where(eq(marketListings.snapshotId, second.id))).length).toBeGreaterThan(0);
    const [stripped] = await h.db.select().from(sourceSnapshots).where(eq(sourceSnapshots.id, first.id));
    expect(stripped!.kind).toBe("aggregate");
    expect((await getHistory(h.db, market.id, [2840], since, until)).get(2840)!.length).toBe(before);

    // The newest snapshot is never stripped, however old.
    expect(await pruneOldListings(h.db, new Date(laterAt.getTime() + 10 * 86_400_000))).toBe(0);
    expect((await latestSnapshot(h.db, market.id))!.id).toBe(second.id);
  });

  it("returns 30 days of hourly prices including the newest snapshot", async () => {
    const service = new MarketService(h.db, { adapter: new FixtureAdapter() });
    const ctx = await service.context(new Date());
    const pts = await service.trendHistory(ctx, 2840);
    expect(pts[pts.length - 1]!.observedAt.getTime()).toBe(ctx.snapshot!.observedAt.getTime());
  });
});
