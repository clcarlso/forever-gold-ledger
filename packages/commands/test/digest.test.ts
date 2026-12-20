import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALERT_IDS, checkAlerts, digestDue, execute, handleComponent, markAlertSent, renderText, takePendingAlerts, type CommandEnv, type Invocation } from "@fgl/commands";
import { toLocal } from "@fgl/core";
import { alertEvents, alertRules, openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, MarketService, seedFromFixture } from "@fgl/market";
import { and, eq } from "drizzle-orm";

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
  };
});
afterAll(() => h.close());

function inv(name: string, sub: string, options: Invocation["options"] = {}, user = "digest-1"): Invocation {
  return { name, subcommand: sub, options, interactionId: `d-${++seq}`, caller: { discordUserId: user, displayName: "P", guildId: "guild-1" } };
}
const pending = async (user: string) => (await takePendingAlerts(env, clock)).filter((a) => a.discordUserId === user);

describe("digest timing", () => {
  it("is due from the hour for 3 hours, once per local day", () => {
    // 8 AM CST = 14:00 UTC.
    expect(digestDue(new Date("2026-12-20T13:59:00Z"), "America/Chicago", 8)).toBeNull();
    expect(digestDue(new Date("2026-12-20T14:05:00Z"), "America/Chicago", 8)).toBe("2026-12-20");
    expect(digestDue(new Date("2026-12-20T16:05:00Z"), "America/Chicago", 8)).toBe("2026-12-20");
    expect(digestDue(new Date("2026-12-20T17:05:00Z"), "America/Chicago", 8)).toBeNull();
    // 11 PM digest checked at 1 AM: still the previous day's digest.
    expect(digestDue(new Date("2026-12-21T07:05:00Z"), "America/Chicago", 23)).toBe("2026-12-20");
  });
});

describe("morning digest", () => {
  it("turns on, sends once a day with portfolio, watchlist and flips", async () => {
    const hour = toLocal(clock, "America/Chicago").hour;
    const on = renderText(await execute(env, inv("alerts", "digest", { on: true, hour })));
    expect(on).toMatch(/Morning digest \*\*on\*\*/);
    expect(on).toMatch(/Morning digest\n🟢 Daily at/);

    await execute(env, inv("watch", "add", { item: "Copper Bar", price: "1c" }));
    await checkAlerts(env);
    const dms = (await pending("digest-1")).filter((a) => /market digest/.test(renderText(a.reply)));
    expect(dms).toHaveLength(1);
    const text = renderText(dms[0]!.reply);
    expect(text).toMatch(/Portfolio/);
    expect(text).toMatch(/Worth about/);
    expect(text).toMatch(/Watchlist since yesterday/);
    expect(text).toMatch(/Copper Bar/);
    expect(text).toMatch(/Best flips/);
    expect(text).toMatch(/Turn off digest/);
    await markAlertSent(env, dms[0]!.id, clock);

    // Later the same day: nothing new.
    await checkAlerts(env);
    const again = await h.db.select().from(alertEvents).where(eq(alertEvents.signal, "digest"));
    expect(again).toHaveLength(1);

    // The portfolio value is kept for tomorrow's "since the last digest" line.
    const [rule] = await h.db.select().from(alertRules).where(eq(alertRules.signal, "digest"));
    expect(typeof (rule!.params as { lastValueCopper?: number }).lastValueCopper).toBe("number");
  });

  it("is not sent outside the hour window", async () => {
    const hour = (toLocal(clock, "America/Chicago").hour + 5) % 24;
    await execute(env, inv("alerts", "digest", { hour }, "digest-later"));
    await checkAlerts(env);
    expect(await pending("digest-later")).toHaveLength(0);
  });

  it("skips flips on stale data but still sends", async () => {
    const saved = clock;
    clock = new Date(snapshotAt.getTime() + 5 * 60 * 60_000);
    const hour = toLocal(clock, "America/Chicago").hour;
    await execute(env, inv("alerts", "digest", { hour }, "digest-stale"));
    await checkAlerts(env);
    const dms = await pending("digest-stale");
    expect(dms).toHaveLength(1);
    expect(renderText(dms[0]!.reply)).toMatch(/Skipped: market data is stale/);
    clock = saved;
  });

  it("turns off from the DM button and the panel button", async () => {
    const [rule] = await h.db.select().from(alertRules).where(eq(alertRules.signal, "digest"));
    const stop = await handleComponent(env, { customId: ALERT_IDS.stop(rule!.id), interactionId: `c-${++seq}`, caller: { discordUserId: "digest-1", guildId: null } });
    expect("update" in stop && renderText(stop.update)).toMatch(/Morning digest is off/);
    const [off] = await h.db.select().from(alertRules).where(eq(alertRules.id, rule!.id));
    expect(off!.enabled).toBe(false);

    const toggle = await handleComponent(env, { customId: ALERT_IDS.toggleDigest, interactionId: `c-${++seq}`, caller: { discordUserId: "digest-1", guildId: "guild-1" } });
    expect("update" in toggle && renderText(toggle.update)).toMatch(/Morning digest \*\*on\*\*/);
    const [back] = await h.db.select().from(alertRules).where(and(eq(alertRules.id, rule!.id), eq(alertRules.enabled, true)));
    expect(back).toBeDefined();
  });

  it("rejects a bad hour", async () => {
    expect(renderText(await execute(env, inv("alerts", "digest", { hour: 25 })))).toMatch(/0 \(midnight\) to 23/);
  });
});
