import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ALERT_IDS,
  checkAlerts,
  cid,
  interact,
  execute,
  handleComponent,
  inQuietHours,
  markAlertSent,
  renderText,
  takePendingAlerts,
  type CommandEnv,
  type Invocation,
} from "@fgl/commands";
import { alertEvents, alertRules, items, openMigratedDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import { FixtureAdapter, MarketService, seedFromFixture } from "@fgl/market";
import { eq } from "drizzle-orm";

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

function inv(name: string, sub: string, options: Invocation["options"] = {}, user = "alert-1"): Invocation {
  return { name, subcommand: sub, options, interactionId: `a-${++seq}`, caller: { discordUserId: user, displayName: "P", guildId: "guild-1" } };
}
const click = (customId: string, user: string, guildId: string | null, values?: string[]) =>
  handleComponent(env, { customId, values, interactionId: `c-${++seq}`, caller: { discordUserId: user, guildId } });
const pending = async (user: string) => (await takePendingAlerts(env, clock)).filter((a) => a.discordUserId === user);

describe("watchlist price alerts", () => {
  it("adds a watch, alerts once per dip, and re-arms when the price goes back up", async () => {
    const added = renderText(await execute(env, inv("watch", "add", { item: "Copper Bar", price: "50g" })));
    expect(added).toMatch(/Watching \*\*Copper Bar\*\*/);
    expect(added).toMatch(/already there/);

    const first = await checkAlerts(env);
    expect(first.queued).toBeGreaterThanOrEqual(1);
    const dms = await pending("alert-1");
    expect(dms).toHaveLength(1);
    const dm = renderText(dms[0]!.reply);
    expect(dm).toMatch(/Copper Bar is/);
    expect(dm).toMatch(/Snooze 24h/);

    // Same snapshot again: nothing new.
    expect((await checkAlerts(env)).queued).toBe(0);
    await markAlertSent(env, dms[0]!.id, clock);
    expect(await pending("alert-1")).toHaveLength(0);

    // Price above target: the rule re-arms.
    const [rule] = await h.db.select().from(alertRules).where(eq(alertRules.signal, "price_below"));
    expect(rule!.armed).toBe(false);
    await execute(env, inv("watch", "add", { item: "Copper Bar", price: "1c" }));
    await checkAlerts(env);
    const [again] = await h.db.select().from(alertRules).where(eq(alertRules.id, rule!.id));
    expect(again!.armed).toBe(true);
    expect(await pending("alert-1")).toHaveLength(0);
  });

  it("lists and removes watches", async () => {
    const list = renderText(await execute(env, inv("watch", "list")));
    expect(list).toMatch(/Watchlist \(1\)/);
    expect(list).toMatch(/Copper Bar\*\* ≤ 1c/);
    const removed = renderText(await execute(env, inv("watch", "remove", { item: "Copper Bar" })));
    expect(removed).toMatch(/Stopped watching/);
    expect(removed).toMatch(/Watchlist \(0\)/);
  });

  it("never alerts from stale data", async () => {
    await execute(env, inv("watch", "add", { item: "Copper Bar", price: "50g" }, "alert-stale"));
    const saved = clock;
    clock = new Date(snapshotAt.getTime() + 5 * 60 * 60_000);
    const r = await checkAlerts(env);
    expect(r.skipped.some((s) => /stale/.test(s.reason))).toBe(true);
    clock = saved;
    await execute(env, inv("watch", "remove", { item: "Copper Bar" }, "alert-stale"));
  });
});

describe("vendor flips", () => {
  const vendor = (user: string) => interact(env, { customId: cid("m", "deals", "vendor"), interactionId: `v-${++seq}`, caller: { discordUserId: user, displayName: "P", guildId: "guild-1" } });

  it("says so when no vendor price is known yet", async () => {
    const before = await h.db.select({ id: items.id, v: items.vendorSellCopper }).from(items);
    await h.db.update(items).set({ vendorSellCopper: 0 });
    expect(renderText(await vendor("vendor-1"))).toMatch(/Vendor prices haven't loaded yet/);
    for (const r of before) await h.db.update(items).set({ vendorSellCopper: r.v }).where(eq(items.id, r.id));
  });

  it("lists only items under the vendor price, and DMs them once", async () => {
    await h.db.update(items).set({ vendorSellCopper: 1_000_000 }).where(eq(items.name, "Copper Bar"));
    const mine = await vendor("vendor-1");
    const text = renderText(mine);
    expect(mine.controls!.flat().map((c) => c.id)).toContain(cid("sh", "vendor"));
    const copy = await interact(env, { customId: cid("sh", "vendor"), interactionId: `v-${++seq}`, caller: { discordUserId: "vendor-1", displayName: "P", guildId: "guild-1" } });
    expect(copy.ephemeral).toBe(false);
    expect(copy.controls).toBeUndefined();
    expect(renderText(copy)).not.toMatch(/buy \d|[+-]\d+[gsc]/);
    expect(text).toMatch(/sell to any vendor/);
    expect(text).toMatch(/1\. Copper Bar/);

    expect(renderText(await execute(env, inv("alerts", "vendor", { min_profit: "1g" }, "vendor-1")))).toMatch(/Vendor flip alerts \*\*on\*\*/);
    await execute(env, inv("alerts", "flips", { min_profit: "1c" }, "vendor-1"));
    await checkAlerts(env);
    const dms = await pending("vendor-1");
    const vendorDm = dms.map((d) => renderText(d.reply)).filter((t) => /Vendor flip: Copper Bar/.test(t));
    expect(vendorDm).toHaveLength(1);
    expect(vendorDm[0]).toMatch(/Sell to a vendor at 100g/);
    // The flip DM leaves vendor items to the vendor one.
    expect(dms.map((d) => renderText(d.reply)).filter((t) => /Copper Bar/.test(t))).toHaveLength(1);
    for (const d of dms) await markAlertSent(env, d.id, clock);
    await checkAlerts(env);
    expect(await pending("vendor-1")).toHaveLength(0);

    const off = await click(ALERT_IDS.toggleVendor, "vendor-1", "guild-1");
    expect("update" in off && renderText(off.update)).toMatch(/Vendor flip alerts \*\*off\*\*/);
    await execute(env, inv("alerts", "flips", { on: false }, "vendor-1"));
    await h.db.update(items).set({ vendorSellCopper: 0 }).where(eq(items.name, "Copper Bar"));
  });
});

describe("flip alerts", () => {
  it("DMs new flips once and not the same items again", async () => {
    const on = renderText(await execute(env, inv("alerts", "flips", { on: true, min_profit: "1c" }, "flipper")));
    expect(on).toMatch(/Flip alerts \*\*on\*\*/);
    await checkAlerts(env);
    const dms = await pending("flipper");
    expect(dms).toHaveLength(1);
    expect(renderText(dms[0]!.reply)).toMatch(/Buy \*\*\d+\*\* at ≤/);
    await markAlertSent(env, dms[0]!.id, clock);
    await checkAlerts(env);
    expect(await pending("flipper")).toHaveLength(0);
  });

  it("turns off from the panel button", async () => {
    const r = await click(ALERT_IDS.toggleFlips, "flipper", "guild-1");
    expect("update" in r && renderText(r.update)).toMatch(/Flip alerts \*\*off\*\*/);
  });
});

describe("stop-loss alerts", () => {
  it("DMs once when a holding sells well below cost, again only after a further drop", async () => {
    // Copper Bar's cheapest listing in the fixture is 90c: paying 2s is a 55% drop.
    const bought = await execute(env, inv("buy", "", { item: "Copper Bar", quantity: 10, price: "2s" }, "holder"));
    expect(renderText(bought)).not.toMatch(/Couldn't do that/);
    expect(await pending("holder")).toHaveLength(0);
    const on = renderText(await execute(env, inv("alerts", "stoploss", { on: true, drop: 20 }, "holder")));
    expect(on).toMatch(/Stop-loss \*\*on\*\*/);
    await checkAlerts(env);
    const dms = await pending("holder");
    expect(dms).toHaveLength(1);
    const dm = renderText(dms[0]!.reply);
    expect(dm).toMatch(/Copper Bar is down 55/);
    expect(dm).toMatch(/You hold \*\*10\*\*/);
    expect(dm).toMatch(/after the AH cut/);
    await markAlertSent(env, dms[0]!.id, clock);
    // Same snapshot, and no further 20% step: nothing new.
    await checkAlerts(env);
    expect(await pending("holder")).toHaveLength(0);
  });

  it("stays quiet for holdings near cost and when off", async () => {
    await execute(env, inv("buy", "", { item: "Copper Bar", quantity: 5, price: "95c" }, "near-cost"));
    await execute(env, inv("alerts", "stoploss", {}, "near-cost"));
    await checkAlerts(env);
    expect(await pending("near-cost")).toHaveLength(0);
    const off = await click(ALERT_IDS.toggleStopLoss, "holder", "guild-1");
    expect("update" in off && renderText(off.update)).toMatch(/Stop-loss alerts \*\*off\*\*/);
  });
});

describe("DM buttons and settings", () => {
  it("snooze and stop work under a DM; panel buttons do not", async () => {
    await execute(env, inv("watch", "add", { item: "Copper Bar", price: "50g" }, "dm-user"));
    const [rule] = await h.db.select().from(alertRules).where(eq(alertRules.signal, "price_below")).orderBy(alertRules.id);
    const mine = (await h.db.select().from(alertRules)).filter((r) => r.id >= rule!.id).at(-1)!;
    const snooze = await click(ALERT_IDS.snooze(mine.id), "dm-user", null);
    expect("update" in snooze && renderText(snooze.update)).toMatch(/Snoozed/);
    // Snoozed: no DM.
    await checkAlerts(env);
    expect(await pending("dm-user")).toHaveLength(0);
    // Someone else can't stop it.
    const other = await click(ALERT_IDS.stop(mine.id), "intruder", null);
    expect("update" in other && renderText(other.update)).toMatch(/already removed/);
    const stop = await click(ALERT_IDS.stop(mine.id), "dm-user", null);
    expect("update" in stop && renderText(stop.update)).toMatch(/Stopped watching/);
    const panelInDm = await click(ALERT_IDS.test, "dm-user", null);
    expect("update" in panelInDm && renderText(panelInDm.update)).toMatch(/not in DMs/);
  });

  it("queues a test DM and expires old unsent alerts", async () => {
    const r = await click(ALERT_IDS.test, "tester", "guild-1");
    expect("update" in r && renderText(r.update)).toMatch(/Test DM on its way/);
    expect(await pending("tester")).toHaveLength(1);
    const saved = clock;
    clock = new Date(clock.getTime() + 3 * 60 * 60_000);
    expect(await pending("tester")).toHaveLength(0);
    clock = saved;
    const rows = await h.db.select().from(alertEvents).where(eq(alertEvents.signal, "test"));
    expect(rows[0]!.status).toBe("expired");
  });

  it("quiet hours skip the check and wrap past midnight", async () => {
    expect(inQuietHours(new Date("2026-12-20T06:00:00Z"), "America/Chicago", 23, 7)).toBe(true); // 12 AM CST
    expect(inQuietHours(new Date("2026-12-20T18:00:00Z"), "America/Chicago", 23, 7)).toBe(false); // 12 PM CST
    expect(inQuietHours(new Date("2026-12-20T18:00:00Z"), "America/Chicago", 9, 17)).toBe(true);
    expect(inQuietHours(new Date("2026-12-20T18:00:00Z"), "America/Chicago", null, null)).toBe(false);
    const set = renderText(await execute(env, inv("alerts", "quiet", { start: 0, end: 23 }, "sleepy")));
    expect(set).toMatch(/No alerts from \*\*12 AM\*\* to \*\*11 PM\*\*/);
    await execute(env, inv("watch", "add", { item: "Copper Bar", price: "50g" }, "sleepy"));
    const r = await checkAlerts(env);
    expect(r.skipped.some((s) => s.reason === "quiet hours")).toBe(true);
    expect(await pending("sleepy")).toHaveLength(0);
  });
});
