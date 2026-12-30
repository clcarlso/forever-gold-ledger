/**
 * Price and flip alerts, sent as Discord DMs.
 *
 * - /watch add <item> <price>: DM me when the cheapest listing is at or below a price.
 * - /alerts flips: DM me when /deals finds a flip worth at least some profit.
 *
 * checkAlerts() runs after each hourly snapshot (in the worker, or in the bot
 * with PGlite) and writes the DMs to alert_events. Only the bot is logged in to
 * Discord, so it sends them (takePendingAlerts / markAlertSent). That keeps it
 * working whether the hourly download runs in the bot or in a separate worker.
 */
import { MoneyError, parseMoney, toLocal } from "@fgl/core";
import { alertEvents, alertRules, items, users } from "@fgl/db";
import { ahCut, buyoutLevels, findDeals, findVendorFlips, planCaps, type Deal } from "@fgl/engine";
import { LedgerError } from "@fgl/ledger";
import type { MarketContext, MarketService } from "@fgl/market";
import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import {
  authorize,
  engineInputs,
  itemOrExplain,
  settingsFromPreferences,
  UserError,
  userCtx,
  userMarket,
  vendorBudget,
  type CommandEnv,
  type ComponentInvocation,
  type ComponentResult,
  type Invocation,
  type UserCtx,
} from "./handlers";
import { checkDigests, digestParams, setDigest, SIGNAL_DIGEST } from "./digest";
import { COLORS, clip, confidence, errorReply, g, gs, marketFooter, roi, sellTime, signed, type Control, type Embed, type Reply } from "./render";

export const SIGNAL_BELOW = "price_below";
export const SIGNAL_FLIP = "flip";
/** Something is listed for less than a vendor pays. */
export const SIGNAL_VENDOR = "vendor_flip";
/** Stop-loss: something you hold is now selling well below what you paid. */
export const SIGNAL_STOP_LOSS = "stop_loss";
/** Default stop-loss drop: 15% below your average cost. */
export const DEFAULT_STOP_LOSS_BPS = 1_500;
/** The same holding is not flagged again within this many minutes (unless it falls a further step). */
export const STOP_LOSS_REPEAT_MINUTES = 24 * 60;
const SIGNAL_TEST = "test";

/** Default minimum profit for a flip alert: 50s. */
export const DEFAULT_FLIP_MIN_PROFIT = 5_000;
/** The same item is not offered as a flip again within this many minutes. */
export const FLIP_REPEAT_MINUTES = 360;
/** Unsent alerts older than this are dropped: the price may have moved. */
export const ALERT_MAX_AGE_MS = 2 * 60 * 60_000;
const MAX_WATCHES = 25;
const FLIPS_PER_DM = 3;

type RuleRow = typeof alertRules.$inferSelect;
type EventRow = typeof alertEvents.$inferSelect;

// ---------------------------------------------------------------------------
// Component ids. Not quick actions (ids.ts): these must also work under a DM.
// ---------------------------------------------------------------------------

const AL = "fgl:al";
export const ALERT_IDS = {
  toggleFlips: `${AL}:flips`,
  toggleVendor: `${AL}:vendor`,
  toggleDigest: `${AL}:digest`,
  toggleStopLoss: `${AL}:stoploss`,
  test: `${AL}:test`,
  remove: `${AL}:rm`,
  refresh: `${AL}:view`,
  snooze: (ruleId: number) => `${AL}:snooze:${ruleId}`,
  stop: (ruleId: number) => `${AL}:stop:${ruleId}`,
};

export function isAlertComponent(customId: string): boolean {
  return customId.startsWith(`${AL}:`);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function opt(inv: Invocation, name: string): string | undefined {
  const v = inv.options[name];
  return v === undefined || v === null || v === "" ? undefined : String(v);
}

/** 1500 bps → "15%" */
function wholePct(bps: number): string {
  return `${Math.round(bps / 100)}%`;
}

function hourLabel(h: number): string {
  const suffix = h < 12 ? "AM" : "PM";
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${twelve} ${suffix}`;
}

/** True when `now` falls in the user's quiet hours (local time). Start 23, end 7 = 11 PM to 7 AM. */
export function inQuietHours(now: Date, timeZone: string, start: number | null, end: number | null): boolean {
  if (start === null || end === null || start === end) return false;
  const h = toLocal(now, timeZone).hour;
  return start < end ? h >= start && h < end : h >= start || h < end;
}

function lowestAsk(book: Awaited<ReturnType<MarketService["book"]>>): { price: number | null; supply: number } {
  const levels = buyoutLevels(book);
  return { price: levels[0]?.unitPrice ?? null, supply: levels.reduce((n, l) => n + l.quantity, 0) };
}

/** Units and total cost listed at or below a price. */
function unitsAtOrBelow(book: Awaited<ReturnType<MarketService["book"]>>, max: number): { units: number; cost: number } {
  let units = 0;
  let cost = 0;
  for (const l of buyoutLevels(book)) {
    if (l.unitPrice! > max) break;
    units += l.quantity;
    cost += l.quantity * l.unitPrice!;
  }
  return { units, cost };
}

async function userRules(env: CommandEnv, userId: number): Promise<RuleRow[]> {
  return env.db.select().from(alertRules).where(eq(alertRules.userId, userId)).orderBy(asc(alertRules.id));
}

function targetOf(rule: RuleRow): number {
  return Number((rule.params as { targetCopper?: number }).targetCopper ?? 0);
}
function dropBpsOf(rule: RuleRow | undefined): number {
  return Number((rule?.params as { dropBps?: number } | undefined)?.dropBps ?? DEFAULT_STOP_LOSS_BPS);
}
function minProfitOf(rule: RuleRow | undefined): number {
  return Number((rule?.params as { minProfitCopper?: number } | undefined)?.minProfitCopper ?? DEFAULT_FLIP_MIN_PROFIT);
}

async function itemNames(env: CommandEnv, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const rows = await env.db.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, ids));
  return new Map(rows.map((r) => [r.id, r.name]));
}

// ---------------------------------------------------------------------------
// /watch and /alerts
// ---------------------------------------------------------------------------

export async function watchCommand(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  if (inv.subcommand === "list") return alertsPanel(env, u);
  const query = opt(inv, "item");
  if (!query) throw new UserError("Missing option: item");
  const item = await itemOrExplain(env, query);
  const rules = await userRules(env, u.userId);
  const existing = rules.find((r) => r.signal === SIGNAL_BELOW && r.itemId === item.id);

  if (inv.subcommand === "remove") {
    if (!existing) throw new UserError(`${item.name} is not on your watchlist.`);
    await env.db.delete(alertRules).where(eq(alertRules.id, existing.id));
    return alertsPanel(env, u, `🗑️ Stopped watching **${item.name}**.`);
  }

  const priceText = opt(inv, "price");
  if (!priceText) throw new UserError("Missing option: price");
  const target = parseMoney(priceText);
  if (target <= 0) throw new UserError("The price must be more than 0.");
  if (existing) {
    await env.db.update(alertRules).set({ params: { targetCopper: target }, armed: true, enabled: true, snoozedUntil: null }).where(eq(alertRules.id, existing.id));
  } else {
    if (rules.filter((r) => r.signal === SIGNAL_BELOW).length >= MAX_WATCHES) throw new UserError(`You can watch up to ${MAX_WATCHES} items. Remove one first (/watch remove).`);
    await env.db.insert(alertRules).values({ userId: u.userId, signal: SIGNAL_BELOW, itemId: item.id, params: { targetCopper: target }, cooldownMinutes: 180 });
  }
  const ctx = await u.market.context(env.now());
  const now = lowestAsk(await u.market.book(ctx, item.id));
  const status =
    now.price === null
      ? "Nobody is selling it right now."
      : now.price <= target
        ? `It's **already there** (cheapest ${g(now.price)}), so expect a DM after the next hourly check.`
        : `Cheapest now: ${g(now.price)}, ${gs(now.price - target)} above your price.`;
  return alertsPanel(env, u, `🔔 ${existing ? "Updated" : "Watching"} **${item.name}**: I'll DM you when it's **≤ ${g(target)}** each.\n${status}`);
}

export async function alertsCommand(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  switch (inv.subcommand) {
    case "flips": {
      const on = inv.options.on;
      const enabled = on === undefined ? true : on === true || on === "true";
      const minText = opt(inv, "min_profit");
      const minProfit = minText !== undefined ? parseMoney(minText) : undefined;
      const rule = await setFlipAlerts(env, u.userId, enabled, minProfit);
      return alertsPanel(env, u, enabled ? `💰 Flip alerts **on**: I'll DM you flips worth **${gs(minProfitOf(rule))}** or more.` : "💰 Flip alerts **off**.");
    }
    case "vendor": {
      const on = inv.options.on;
      const enabled = on === undefined ? true : on === true || on === "true";
      const minText = opt(inv, "min_profit");
      const rule = await setFlipAlerts(env, u.userId, enabled, minText !== undefined ? parseMoney(minText) : undefined, SIGNAL_VENDOR);
      return alertsPanel(env, u, enabled ? `🏪 Vendor flip alerts **on**: I'll DM you items a vendor buys for **${gs(minProfitOf(rule))}** or more profit.` : "🏪 Vendor flip alerts **off**.");
    }
    case "digest": {
      const on = inv.options.on;
      const enabled = on === undefined ? true : on === true || on === "true";
      const hour = inv.options.hour === undefined || inv.options.hour === null ? undefined : Number(inv.options.hour);
      if (hour !== undefined && !(Number.isInteger(hour) && hour >= 0 && hour <= 23)) throw new UserError("The hour is a whole number from 0 (midnight) to 23 (11 PM).");
      const rule = await setDigest(env, u.userId, enabled, hour);
      return alertsPanel(
        env,
        u,
        enabled
          ? `☀️ Morning digest **on**: every day at about **${hourLabel(digestParams(rule).hour)}** (${u.preferences.timezone}) I'll DM your portfolio value, watchlist moves and best flips.`
          : "☀️ Morning digest **off**.",
      );
    }
    case "stoploss": {
      const on = inv.options.on;
      const enabled = on === undefined ? true : on === true || on === "true";
      const drop = inv.options.drop === undefined || inv.options.drop === "" ? undefined : Number(inv.options.drop);
      if (drop !== undefined && !(drop >= 1 && drop <= 90)) throw new UserError("The drop is a percent from 1 to 90.");
      const rule = await setStopLoss(env, u.userId, enabled, drop === undefined ? undefined : Math.round(drop * 100));
      return alertsPanel(
        env,
        u,
        enabled ? `🔻 Stop-loss **on**: I'll DM you when something you hold sells for **${wholePct(dropBpsOf(rule))}** or more below what you paid.` : "🔻 Stop-loss alerts **off**.",
      );
    }
    case "quiet": {
      const off = inv.options.off === true || inv.options.off === "true";
      const start = inv.options.start === undefined ? undefined : Number(inv.options.start);
      const end = inv.options.end === undefined ? undefined : Number(inv.options.end);
      if (off) {
        u.preferences = await env.ledger.updatePreferences(u.userId, { alertQuietStart: null, alertQuietEnd: null });
        return alertsPanel(env, u, "🌙 Quiet hours removed. Alerts can arrive any time.");
      }
      if (start === undefined || end === undefined) throw new UserError("Give both start and end (hours 0-23), or set off: True.");
      if (![start, end].every((h) => Number.isInteger(h) && h >= 0 && h <= 23)) throw new UserError("Hours are whole numbers from 0 (midnight) to 23 (11 PM).");
      if (start === end) throw new UserError("Start and end can't be the same hour.");
      u.preferences = await env.ledger.updatePreferences(u.userId, { alertQuietStart: start, alertQuietEnd: end });
      return alertsPanel(env, u, `🌙 No alerts from **${hourLabel(start)}** to **${hourLabel(end)}** (${u.preferences.timezone}).`);
    }
    default:
      return alertsPanel(env, u);
  }
}

async function setFlipAlerts(env: CommandEnv, userId: number, enabled: boolean, minProfit?: number, signal: typeof SIGNAL_FLIP | typeof SIGNAL_VENDOR = SIGNAL_FLIP): Promise<RuleRow> {
  if (minProfit !== undefined && minProfit <= 0) throw new UserError("The minimum profit must be more than 0.");
  const [existing] = await env.db.select().from(alertRules).where(and(eq(alertRules.userId, userId), eq(alertRules.signal, signal)));
  const params = { minProfitCopper: minProfit ?? minProfitOf(existing) };
  if (existing) {
    const [row] = await env.db.update(alertRules).set({ enabled, params, snoozedUntil: enabled ? null : existing.snoozedUntil }).where(eq(alertRules.id, existing.id)).returning();
    return row!;
  }
  const [row] = await env.db.insert(alertRules).values({ userId, signal, params, enabled, cooldownMinutes: FLIP_REPEAT_MINUTES }).returning();
  return row!;
}

async function setStopLoss(env: CommandEnv, userId: number, enabled: boolean, dropBps?: number): Promise<RuleRow> {
  const [existing] = await env.db.select().from(alertRules).where(and(eq(alertRules.userId, userId), eq(alertRules.signal, SIGNAL_STOP_LOSS)));
  const params = { dropBps: dropBps ?? dropBpsOf(existing) };
  if (existing) {
    const [row] = await env.db.update(alertRules).set({ enabled, params, snoozedUntil: enabled ? null : existing.snoozedUntil }).where(eq(alertRules.id, existing.id)).returning();
    return row!;
  }
  const [row] = await env.db.insert(alertRules).values({ userId, signal: SIGNAL_STOP_LOSS, params, enabled, cooldownMinutes: STOP_LOSS_REPEAT_MINUTES }).returning();
  return row!;
}

const DM_HELP =
  "I couldn't DM you. In Discord, open the server's menu → **Privacy Settings** and turn on **Direct Messages**, then tap 📨 **Test DM**.";

async function alertsPanel(env: CommandEnv, u: UserCtx, notice?: string): Promise<Reply> {
  const now = env.now();
  const rules = await userRules(env, u.userId);
  const watches = rules.filter((r) => r.signal === SIGNAL_BELOW);
  const flip = rules.find((r) => r.signal === SIGNAL_FLIP);
  const vendor = rules.find((r) => r.signal === SIGNAL_VENDOR);
  const digest = rules.find((r) => r.signal === SIGNAL_DIGEST);
  const stop = rules.find((r) => r.signal === SIGNAL_STOP_LOSS);
  const names = await itemNames(env, watches.map((w) => w.itemId!).filter(Boolean));
  const ctx = await u.market.context(now);

  const lines: string[] = [];
  for (const w of watches) {
    const target = targetOf(w);
    const cur = lowestAsk(await u.market.book(ctx, w.itemId!));
    const state =
      w.snoozedUntil && w.snoozedUntil > now
        ? "💤 snoozed"
        : cur.price === null
          ? "none listed"
          : cur.price <= target
            ? `🟢 now ${g(cur.price)}`
            : `now ${g(cur.price)}`;
    lines.push(`• **${names.get(w.itemId!) ?? `Item ${w.itemId}`}** ≤ ${g(target)} · ${state}`);
  }

  const flipLine = flip?.enabled
    ? flip.snoozedUntil && flip.snoozedUntil > now
      ? `💤 Snoozed until ${toLocalShort(flip.snoozedUntil, u.preferences.timezone)}`
      : `🟢 On · profit ≥ **${gs(minProfitOf(flip))}** · medium or high confidence`
    : "⚪ Off";
  const vendorLine = vendor?.enabled
    ? vendor.snoozedUntil && vendor.snoozedUntil > now
      ? `💤 Snoozed until ${toLocalShort(vendor.snoozedUntil, u.preferences.timezone)}`
      : `🟢 On · profit ≥ **${gs(minProfitOf(vendor))}** per item`
    : "⚪ Off";
  const stopLine = stop?.enabled
    ? stop.snoozedUntil && stop.snoozedUntil > now
      ? `💤 Snoozed until ${toLocalShort(stop.snoozedUntil, u.preferences.timezone)}`
      : `🟢 On · DM when something you hold sells **${wholePct(dropBpsOf(stop))}+** below what you paid`
    : "⚪ Off";
  const qs = u.preferences.alertQuietStart;
  const qe = u.preferences.alertQuietEnd;
  const quiet = qs !== null && qe !== null && qs !== qe ? `${hourLabel(qs)} to ${hourLabel(qe)} (${u.preferences.timezone})` : "None";

  const [lastFail] = await env.db
    .select()
    .from(alertEvents)
    .where(and(eq(alertEvents.userId, u.userId), eq(alertEvents.status, "failed")))
    .orderBy(desc(alertEvents.id))
    .limit(1);
  const [lastSent] = await env.db
    .select({ id: alertEvents.id })
    .from(alertEvents)
    .where(and(eq(alertEvents.userId, u.userId), eq(alertEvents.status, "sent")))
    .orderBy(desc(alertEvents.id))
    .limit(1);
  const dmBroken = lastFail && (!lastSent || lastSent.id < lastFail.id);

  const embed: Embed = {
    title: "🔔 Your alerts",
    description: [notice, dmBroken ? `⚠️ ${DM_HELP}` : null, "I check after each hourly market download and DM you only when something new happens."].filter(Boolean).join("\n\n"),
    color: dmBroken ? COLORS.warn : COLORS.info,
    fields: [
      { name: `👀 Watchlist (${watches.length})`, value: lines.length ? clip(lines.join("\n")) : "Nothing yet. Add one with `/watch add`." },
      { name: "💰 Flip alerts", value: flipLine },
      { name: "🏪 Vendor flips (listed below the vendor price)", value: vendorLine },
      { name: "🔻 Stop-loss (what you hold)", value: stopLine },
      { name: "☀️ Morning digest", value: digest?.enabled ? `🟢 Daily at ${hourLabel(digestParams(digest).hour)}` : "⚪ Off", inline: true },
      { name: "🌙 Quiet hours", value: quiet, inline: true },
    ],
    footer: marketFooter(ctx, u.preferences.timezone),
  };
  const controls: Control[][] = [];
  if (watches.length)
    controls.push([
      {
        kind: "select",
        id: ALERT_IDS.remove,
        placeholder: "🗑️ Stop watching…",
        options: watches.slice(0, 25).map((w) => ({ label: clip(names.get(w.itemId!) ?? `Item ${w.itemId}`, 100), value: String(w.id), description: `≤ ${g(targetOf(w))}` })),
      },
    ]);
  controls.push([
    { kind: "button", id: ALERT_IDS.toggleFlips, label: flip?.enabled ? "Flip alerts off" : "Flip alerts on", emoji: "💰", style: flip?.enabled ? "secondary" : "success" },
    { kind: "button", id: ALERT_IDS.toggleVendor, label: vendor?.enabled ? "Vendor flips off" : "Vendor flips on", emoji: "🏪", style: vendor?.enabled ? "secondary" : "success" },
    { kind: "button", id: ALERT_IDS.toggleStopLoss, label: stop?.enabled ? "Stop-loss off" : "Stop-loss on", emoji: "🔻", style: stop?.enabled ? "secondary" : "success" },
    { kind: "button", id: ALERT_IDS.toggleDigest, label: digest?.enabled ? "Digest off" : "Digest on", emoji: "☀️", style: digest?.enabled ? "secondary" : "success" },
  ]);
  controls.push([
    { kind: "button", id: ALERT_IDS.test, label: "Test DM", emoji: "📨", style: "secondary" },
    { kind: "button", id: ALERT_IDS.refresh, label: "Refresh", emoji: "🔄", style: "secondary" },
  ]);
  return { ephemeral: true, embeds: [embed], controls };
}

function toLocalShort(d: Date, timeZone: string): string {
  const l = toLocal(d, timeZone);
  return `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][l.month - 1]} ${l.day}, ${hourLabel(l.hour).replace(" ", `:${String(l.minute).padStart(2, "0")} `)}`;
}

// ---------------------------------------------------------------------------
// Buttons (panel in a server, and Snooze / Stop under a DM)
// ---------------------------------------------------------------------------

export async function handleAlertComponent(env: CommandEnv, c: ComponentInvocation): Promise<ComponentResult> {
  const [, , action, arg] = c.customId.split(":");
  const inDm = !c.caller.guildId;
  const dmAction = action === "snooze" || action === "stop";
  // Under a DM only Snooze and Stop work, and only for someone who already uses the bot.
  const auth = inDm && dmAction ? authorize({ allowedGuildIds: [], allowedUserIds: env.allowedUserIds }, c.caller) : authorize(env, c.caller);
  if (!auth.ok) return { update: errorReply(auth.reason) };
  try {
    if (dmAction) {
      const user = await env.ledger.getUserByDiscordId(c.caller.discordUserId);
      const [rule] = user ? await env.db.select().from(alertRules).where(and(eq(alertRules.id, Number(arg)), eq(alertRules.userId, user.id))) : [];
      if (!rule) return { update: dmNote("This alert was already removed.") };
      const name = rule.itemId ? ((await itemNames(env, [rule.itemId])).get(rule.itemId) ?? `item ${rule.itemId}`) : rule.signal === SIGNAL_DIGEST ? "the morning digest" : rule.signal === SIGNAL_STOP_LOSS ? "stop-loss" : rule.signal === SIGNAL_VENDOR ? "vendor flips" : "flips";
      if (action === "snooze") {
        const until = new Date(env.now().getTime() + 24 * 60 * 60_000);
        await env.db.update(alertRules).set({ snoozedUntil: until }).where(eq(alertRules.id, rule.id));
        return { update: dmNote(`💤 Snoozed alerts for **${name}** for 24 hours. /alerts shows them all.`) };
      }
      if (rule.signal === SIGNAL_FLIP || rule.signal === SIGNAL_VENDOR || rule.signal === SIGNAL_STOP_LOSS || rule.signal === SIGNAL_DIGEST) await env.db.update(alertRules).set({ enabled: false }).where(eq(alertRules.id, rule.id));
      else await env.db.delete(alertRules).where(eq(alertRules.id, rule.id));
      return {
        update: dmNote(
          rule.signal === SIGNAL_FLIP
            ? "🔕 Flip alerts are off. Turn them back on with /alerts."
            : rule.signal === SIGNAL_VENDOR
              ? "🔕 Vendor flip alerts are off. Turn them back on with /alerts."
            : rule.signal === SIGNAL_DIGEST
              ? "🔕 Morning digest is off. Turn it back on with `/alerts digest`."
            : rule.signal === SIGNAL_STOP_LOSS
              ? "🔕 Stop-loss alerts are off. Turn them back on with /alerts."
              : `🔕 Stopped watching **${name}**.`,
        ),
      };
    }
    const u = await userCtx(env, c.caller);
    switch (action) {
      case "flips": {
        const [existing] = await env.db.select().from(alertRules).where(and(eq(alertRules.userId, u.userId), eq(alertRules.signal, SIGNAL_FLIP)));
        const enabled = !existing?.enabled;
        const rule = await setFlipAlerts(env, u.userId, enabled);
        return { update: await alertsPanel(env, u, enabled ? `💰 Flip alerts **on** (profit ≥ ${gs(minProfitOf(rule))}). Change the minimum with \`/alerts flips\`.` : "💰 Flip alerts **off**.") };
      }
      case "vendor": {
        const [existing] = await env.db.select().from(alertRules).where(and(eq(alertRules.userId, u.userId), eq(alertRules.signal, SIGNAL_VENDOR)));
        const enabled = !existing?.enabled;
        const rule = await setFlipAlerts(env, u.userId, enabled, undefined, SIGNAL_VENDOR);
        return { update: await alertsPanel(env, u, enabled ? `🏪 Vendor flip alerts **on** (profit ≥ ${gs(minProfitOf(rule))}). Change the minimum with \`/alerts vendor\`.` : "🏪 Vendor flip alerts **off**.") };
      }
      case "digest": {
        const [existing] = await env.db.select().from(alertRules).where(and(eq(alertRules.userId, u.userId), eq(alertRules.signal, SIGNAL_DIGEST)));
        const enabled = !existing?.enabled;
        const rule = await setDigest(env, u.userId, enabled);
        return {
          update: await alertsPanel(env, u, enabled ? `☀️ Morning digest **on**, daily at ${hourLabel(digestParams(rule).hour)}. Change the time with \`/alerts digest hour:\`.` : "☀️ Morning digest **off**."),
        };
      }
      case "stoploss": {
        const [existing] = await env.db.select().from(alertRules).where(and(eq(alertRules.userId, u.userId), eq(alertRules.signal, SIGNAL_STOP_LOSS)));
        const enabled = !existing?.enabled;
        const rule = await setStopLoss(env, u.userId, enabled);
        return {
          update: await alertsPanel(env, u, enabled ? `🔻 Stop-loss **on** (${wholePct(dropBpsOf(rule))} below what you paid). Change it with \`/alerts stoploss\`.` : "🔻 Stop-loss alerts **off**."),
        };
      }
      case "rm": {
        const id = Number(c.values?.[0]);
        await env.db.delete(alertRules).where(and(eq(alertRules.id, id), eq(alertRules.userId, u.userId)));
        return { update: await alertsPanel(env, u, "🗑️ Removed from your watchlist.") };
      }
      case "test": {
        await queueAlert(env, {
          createdAt: env.now(),
          userId: u.userId,
          signal: SIGNAL_TEST,
          dedupeKey: `test:${u.userId}:${c.interactionId}`,
          payload: {
            ephemeral: false,
            embeds: [{ title: "📨 Test alert", description: "DMs from me work. Price and flip alerts will arrive here.", color: COLORS.ok }],
          },
        });
        return { update: await alertsPanel(env, u, "📨 Test DM on its way. It should arrive within a minute.") };
      }
      case "view":
        return { update: await alertsPanel(env, u) };
    }
    return { update: errorReply("That button is no longer supported. Run /alerts again.") };
  } catch (err) {
    if (err instanceof UserError || err instanceof MoneyError) return { update: errorReply(err.message) };
    if (err instanceof LedgerError) return { update: errorReply(err.message) };
    throw err;
  }
}

function dmNote(text: string): Reply {
  return { ephemeral: false, embeds: [{ title: "🔔 Alerts", description: text, color: COLORS.info }] };
}

// ---------------------------------------------------------------------------
// The hourly check
// ---------------------------------------------------------------------------

export async function queueAlert(
  env: Pick<CommandEnv, "db">,
  row: { createdAt: Date; userId: number; ruleId?: number; signal: string; itemId?: number; marketKey?: string; snapshotId?: number; dedupeKey: string; payload: Reply & { meta?: Record<string, unknown> } },
): Promise<boolean> {
  const inserted = await env.db
    .insert(alertEvents)
    .values({ ...row, payload: row.payload as unknown as Record<string, unknown> })
    .onConflictDoNothing({ target: alertEvents.dedupeKey })
    .returning({ id: alertEvents.id });
  return inserted.length > 0;
}

export interface AlertCheckResult {
  users: number;
  queued: number;
  skipped: { userId: number; reason: string }[];
}

/**
 * Check every enabled alert against the newest snapshot of each user's auction
 * house and queue DMs. Safe to run more than once per snapshot: each alert is
 * keyed by rule (or user) and snapshot, so a repeat queues nothing new.
 */
export async function checkAlerts(env: CommandEnv, now: Date = env.now()): Promise<AlertCheckResult> {
  // The morning digest has its own schedule (digest.ts); it runs at the end.
  const rules = (await env.db.select().from(alertRules).where(eq(alertRules.enabled, true)).orderBy(asc(alertRules.id))).filter((r) => r.signal !== SIGNAL_DIGEST);
  const byUser = new Map<number, RuleRow[]>();
  for (const r of rules) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r]);
  const result: AlertCheckResult = { users: byUser.size, queued: 0, skipped: [] };
  const contexts = new Map<string, MarketContext>();

  for (const [userId, list] of byUser) {
    const [user] = await env.db.select().from(users).where(eq(users.id, userId));
    if (!user) continue;
    if (env.allowedUserIds.length && !env.allowedUserIds.includes(user.discordUserId)) {
      result.skipped.push({ userId, reason: "not on the user allowlist" });
      continue;
    }
    const { preferences, character } = await env.ledger.profile(userId);
    if (inQuietHours(now, preferences.timezone, preferences.alertQuietStart, preferences.alertQuietEnd)) {
      result.skipped.push({ userId, reason: "quiet hours" });
      continue;
    }
    const market = userMarket(env, preferences);
    let ctx = contexts.get(market.descriptor.key);
    if (!ctx) {
      ctx = await market.context(now);
      contexts.set(market.descriptor.key, ctx);
    }
    // Never alert from stale or missing data.
    if (!ctx.freshness.actionable || !ctx.snapshot) {
      result.skipped.push({ userId, reason: `market data ${ctx.freshness.status}` });
      continue;
    }
    const u: UserCtx = { userId, preferences, character, settings: settingsFromPreferences(preferences), market };
    const active = (r: RuleRow) => !r.snoozedUntil || r.snoozedUntil <= now;

    for (const rule of list.filter((r) => r.signal === SIGNAL_BELOW && r.itemId !== null)) {
      if (await checkBelow(env, u, ctx, rule, now, active(rule))) result.queued++;
    }
    const flip = list.find((r) => r.signal === SIGNAL_FLIP);
    const vendor = list.find((r) => r.signal === SIGNAL_VENDOR);
    // With vendor alerts on, those items come in their own DM and not in the flip one too.
    if (flip && active(flip) && (await checkFlips(env, u, ctx, flip, now, !!vendor))) result.queued++;
    if (vendor && active(vendor) && (await checkVendorFlips(env, u, ctx, vendor, now))) result.queued++;
    const stop = list.find((r) => r.signal === SIGNAL_STOP_LOSS);
    if (stop && active(stop)) result.queued += await checkStopLoss(env, u, ctx, stop, now);
  }
  const digests = await checkDigests(env, now);
  result.queued += digests.queued;
  result.skipped.push(...digests.skipped);
  return result;
}

async function checkBelow(env: CommandEnv, u: UserCtx, ctx: MarketContext, rule: RuleRow, now: Date, active: boolean): Promise<boolean> {
  const target = targetOf(rule);
  const book = await u.market.book(ctx, rule.itemId!);
  const { price, supply } = lowestAsk(book);
  if (price === null || price > target) {
    // Back above the target: the next dip alerts again.
    if (!rule.armed) await env.db.update(alertRules).set({ armed: true }).where(eq(alertRules.id, rule.id));
    return false;
  }
  if (!rule.armed || !active) return false;
  if (rule.lastFiredAt && now.getTime() - rule.lastFiredAt.getTime() < rule.cooldownMinutes * 60_000) return false;
  const name = (await itemNames(env, [rule.itemId!])).get(rule.itemId!) ?? `Item ${rule.itemId}`;
  const at = unitsAtOrBelow(book, target);
  const history = (await u.market.history(ctx, [rule.itemId!])).get(rule.itemId!) ?? [];
  const typical = median(history.map((p) => p.minUnitPrice).filter((n): n is number => typeof n === "number" && n > 0));
  const payload: Reply = {
    ephemeral: false,
    embeds: [
      {
        title: `🔔 ${name} is ${g(price)}`,
        description: [
          `At or below your **${g(target)}** target.`,
          `🛒 **${at.units}** for sale at ≤ ${g(target)} (${gs(at.cost)} for all of them) · ${supply} listed in total`,
          typical ? `📊 Usual price this week: ${g(typical)}${price < typical ? ` (**${Math.round((1 - price / typical) * 100)}% below**)` : ""}` : null,
          "Prices move fast: check in game before you buy.",
        ]
          .filter(Boolean)
          .join("\n"),
        color: COLORS.ok,
        footer: marketFooter(ctx, u.preferences.timezone),
      },
    ],
    controls: [
      [
        { kind: "button", id: ALERT_IDS.snooze(rule.id), label: "Snooze 24h", emoji: "💤", style: "secondary" },
        { kind: "button", id: ALERT_IDS.stop(rule.id), label: "Stop watching", emoji: "🔕", style: "secondary" },
      ],
    ],
  };
  const queued = await queueAlert(env, {
    createdAt: now,
    userId: u.userId,
    ruleId: rule.id,
    signal: SIGNAL_BELOW,
    itemId: rule.itemId!,
    marketKey: ctx.market.key,
    snapshotId: ctx.snapshot!.id,
    dedupeKey: `below:${rule.id}:${ctx.snapshot!.id}`,
    payload,
  });
  if (queued) await env.db.update(alertRules).set({ armed: false, lastFiredAt: now }).where(eq(alertRules.id, rule.id));
  return queued;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

async function checkFlips(env: CommandEnv, u: UserCtx, ctx: MarketContext, rule: RuleRow, now: Date, skipVendor: boolean): Promise<boolean> {
  const { dealInputs, cash } = await engineInputs(env, u, ctx);
  const caps = planCaps(cash, u.settings);
  const perDeal = Math.min(caps.budget, caps.positionCap || caps.budget);
  const found = findDeals({ inputs: dealInputs, settings: u.settings, budget: perDeal, freshness: ctx.freshness, limit: 10 });
  const minProfit = minProfitOf(rule);
  const deals = found.deals.filter((d) => d.expectedProfit >= minProfit && d.confidence !== "low" && !(skipVendor && d.kind === "vendor"));
  return queueFlipDm(env, u, ctx, rule, now, deals, {
    title: (ds) => `💰 ${ds.length === 1 ? `Flip: ${ds[0]!.itemName}` : `${ds.length} new flips`}`,
    description: `Worth at least ${gs(minProfit)} each, up to ${g(perDeal)} per flip. Run /deals for the full list.`,
    off: "Turn off flip alerts",
  });
}

async function checkVendorFlips(env: CommandEnv, u: UserCtx, ctx: MarketContext, rule: RuleRow, now: Date): Promise<boolean> {
  const { dealInputs, cash } = await engineInputs(env, u, ctx);
  const minProfit = minProfitOf(rule);
  const found = findVendorFlips({ inputs: dealInputs, budget: vendorBudget(cash, u.settings), freshness: ctx.freshness, minProfit, limit: 25 });
  return queueFlipDm(env, u, ctx, rule, now, found.deals, {
    title: (ds) => `🏪 ${ds.length === 1 ? `Vendor flip: ${ds[0]!.itemName}` : `${ds.length} vendor flips`}`,
    description: `Listed for less than a vendor pays, ${gs(minProfit)} profit or more each. These go fast: check in game before you buy.`,
    off: "Turn off vendor flips",
  });
}

/** Queue one DM with the best few flips not sent in the last hours, and mark the rule as fired. */
async function queueFlipDm(
  env: CommandEnv,
  u: UserCtx,
  ctx: MarketContext,
  rule: RuleRow,
  now: Date,
  candidates: Deal[],
  text: { title: (deals: Deal[]) => string; description: string; off: string },
): Promise<boolean> {
  if (!candidates.length) return false;
  // Don't offer the same item again for a few hours.
  const since = new Date(now.getTime() - (rule.cooldownMinutes || FLIP_REPEAT_MINUTES) * 60_000);
  const recent = await env.db
    .select({ payload: alertEvents.payload })
    .from(alertEvents)
    .where(and(eq(alertEvents.userId, u.userId), eq(alertEvents.signal, rule.signal), gte(alertEvents.createdAt, since)));
  const seen = new Set(recent.flatMap((r) => ((r.payload as { meta?: { itemIds?: number[] } }).meta?.itemIds ?? []) as number[]));
  const deals = candidates.filter((d) => !seen.has(d.itemId)).slice(0, FLIPS_PER_DM);
  if (!deals.length) return false;

  const total = deals.reduce((n, d) => n + d.expectedProfit, 0);
  const payload: Reply & { meta: { itemIds: number[] } } = {
    ephemeral: false,
    meta: { itemIds: deals.map((d) => d.itemId) },
    embeds: [
      {
        title: `${text.title(deals)} · ${signed(total)}`,
        description: text.description,
        color: COLORS.ok,
        fields: deals.map((d) => flipField(d)),
        footer: marketFooter(ctx, u.preferences.timezone),
      },
    ],
    controls: [
      [
        { kind: "button", id: ALERT_IDS.snooze(rule.id), label: "Snooze 24h", emoji: "💤", style: "secondary" },
        { kind: "button", id: ALERT_IDS.stop(rule.id), label: text.off, emoji: "🔕", style: "secondary" },
      ],
    ],
  };
  const queued = await queueAlert(env, {
    createdAt: now,
    userId: u.userId,
    ruleId: rule.id,
    signal: rule.signal,
    marketKey: ctx.market.key,
    snapshotId: ctx.snapshot!.id,
    dedupeKey: `${rule.signal}:${u.userId}:${ctx.snapshot!.id}`,
    payload,
  });
  if (queued) await env.db.update(alertRules).set({ lastFiredAt: now }).where(eq(alertRules.id, rule.id));
  return queued;
}

/**
 * One DM per holding that now sells for `dropBps` or more below its average
 * cost. "Sells for" is the cheapest listing: to sell now you must match it.
 * The same holding is flagged again only after the repeat window, or sooner if
 * it falls another full step (e.g. 15% then 30%).
 */
async function checkStopLoss(env: CommandEnv, u: UserCtx, ctx: MarketContext, rule: RuleRow, now: Date): Promise<number> {
  const dropBps = dropBpsOf(rule);
  const positions = await env.ledger.positions(u.userId);
  if (!positions.length) return 0;
  const listed = await env.ledger.listings(u.userId, "active");
  const names = await itemNames(env, positions.map((p) => p.itemId));
  const since = new Date(now.getTime() - (rule.cooldownMinutes || STOP_LOSS_REPEAT_MINUTES) * 60_000);
  const recent = await env.db
    .select({ itemId: alertEvents.itemId, payload: alertEvents.payload })
    .from(alertEvents)
    .where(and(eq(alertEvents.userId, u.userId), eq(alertEvents.signal, SIGNAL_STOP_LOSS), gte(alertEvents.createdAt, since)));
  const lastDrop = new Map<number, number>();
  for (const r of recent) {
    const d = Number((r.payload as { meta?: { dropBps?: number } }).meta?.dropBps ?? 0);
    if (r.itemId !== null) lastDrop.set(r.itemId, Math.max(lastDrop.get(r.itemId) ?? 0, d));
  }

  let queued = 0;
  for (const p of positions) {
    if (p.quantity <= 0 || p.totalCostCopper <= 0) continue;
    const avgCost = p.totalCostCopper / p.quantity;
    const { price, supply } = lowestAsk(await u.market.book(ctx, p.itemId));
    if (price === null) continue;
    const actualDrop = Math.floor(((avgCost - price) / avgCost) * 10_000);
    if (actualDrop < dropBps) continue;
    // Already flagged recently: only again if it fell at least one more step.
    const prev = lastDrop.get(p.itemId);
    if (prev !== undefined && actualDrop < prev + dropBps) continue;

    const name = names.get(p.itemId) ?? `Item ${p.itemId}`;
    const sellUnit = Math.max(1, price - 1);
    const gross = sellUnit * p.quantity;
    const net = gross - ahCut(gross, u.settings.ahCutBps);
    const loss = net - p.totalCostCopper;
    const listedQty = listed.filter((l) => l.itemId === p.itemId).reduce((n, l) => n + l.quantity, 0);
    const myListing = listed.find((l) => l.itemId === p.itemId);
    // The cheapest listing may be your own: you already chose that price.
    if (myListing && myListing.unitPriceCopper <= price) continue;
    const history = (await u.market.history(ctx, [p.itemId])).get(p.itemId) ?? [];
    const typical = median(history.map((h) => h.minUnitPrice).filter((n) => n > 0));
    const belowUsual = typical !== null && price < typical * 0.85;

    const payload: Reply & { meta: { dropBps: number } } = {
      ephemeral: false,
      meta: { dropBps: actualDrop },
      embeds: [
        {
          title: `🔻 ${name} is down ${wholePct(actualDrop)} from what you paid`,
          description: [
            `📦 You hold **${p.quantity}** (avg **${g(Math.round(avgCost))}** each, ${gs(p.totalCostCopper)} total)${listedQty ? `, ${listedQty} listed` : ""}.`,
            `🏷️ Cheapest now **${g(price)}** · ${supply} listed`,
            `💸 Selling all at ${g(sellUnit)} brings **${gs(net)}** after the AH cut (**${signed(loss)}**).`,
            myListing && myListing.unitPriceCopper > price ? `⚠️ Your listing at ${g(myListing.unitPriceCopper)} is undercut.` : null,
            typical !== null
              ? belowUsual
                ? `📊 Usual price this week ${g(typical)}: this looks like a dip, so holding may recover it.`
                : `📊 Usual price this week ${g(typical)}: the whole market is lower, not just a dip.`
              : null,
            "Your call: sell to cap the loss, or hold if you expect a rebound.",
          ]
            .filter(Boolean)
            .join("\n"),
          color: COLORS.warn,
          footer: marketFooter(ctx, u.preferences.timezone),
        },
      ],
      controls: [
        [
          { kind: "button", id: ALERT_IDS.snooze(rule.id), label: "Snooze 24h", emoji: "💤", style: "secondary" },
          { kind: "button", id: ALERT_IDS.stop(rule.id), label: "Turn off stop-loss", emoji: "🔕", style: "secondary" },
        ],
      ],
    };
    if (
      await queueAlert(env, {
        createdAt: now,
        userId: u.userId,
        ruleId: rule.id,
        signal: SIGNAL_STOP_LOSS,
        itemId: p.itemId,
        marketKey: ctx.market.key,
        snapshotId: ctx.snapshot!.id,
        dedupeKey: `stop:${rule.id}:${p.itemId}:${ctx.snapshot!.id}`,
        payload,
      })
    )
      queued++;
  }
  if (queued) await env.db.update(alertRules).set({ lastFiredAt: now }).where(eq(alertRules.id, rule.id));
  return queued;
}

function flipField(d: Deal) {
  return {
    name: d.itemName,
    value: clip(
      [
        `📈 **${signed(d.expectedProfit)}** (${roi(d.roiBps)}) · ${confidence(d.confidence)}`,
        `🛒 Buy **${d.buyQuantity}** at ≤ **${g(d.maxUnitPrice)}** each (${gs(d.totalCost)} total)`,
        d.kind === "vendor" ? `🏪 Sell to a vendor at ${g(d.targetUnitPrice)} each${d.confidence === "high" ? "" : " (Classic price: check it in game)"}` : `🏷️ List at **${g(d.targetUnitPrice)}** each · sells in ${sellTime(d.expectedDays)}`,
      ].join("\n"),
    ),
  };
}

// ---------------------------------------------------------------------------
// Delivery (the bot)
// ---------------------------------------------------------------------------

export interface PendingAlert {
  id: number;
  discordUserId: string;
  reply: Reply;
  attempts: number;
}

/** Unsent alerts, oldest first. Alerts older than ALERT_MAX_AGE_MS are marked expired instead. */
export async function takePendingAlerts(env: Pick<CommandEnv, "db">, now: Date, limit = 20): Promise<PendingAlert[]> {
  await env.db
    .update(alertEvents)
    .set({ status: "expired" })
    .where(and(eq(alertEvents.status, "pending"), lt(alertEvents.createdAt, new Date(now.getTime() - ALERT_MAX_AGE_MS))));
  const rows = await env.db
    .select({ id: alertEvents.id, payload: alertEvents.payload, attempts: alertEvents.attempts, discordUserId: users.discordUserId })
    .from(alertEvents)
    .innerJoin(users, eq(users.id, alertEvents.userId))
    .where(eq(alertEvents.status, "pending"))
    .orderBy(asc(alertEvents.id))
    .limit(limit);
  return rows.map((r) => {
    const { meta: _meta, ...reply } = r.payload as unknown as Reply & { meta?: unknown };
    return { id: r.id, discordUserId: r.discordUserId, reply, attempts: r.attempts };
  });
}

export async function markAlertSent(env: Pick<CommandEnv, "db">, id: number, now: Date): Promise<void> {
  await env.db.update(alertEvents).set({ status: "sent", sentAt: now, attempts: sql`${alertEvents.attempts} + 1` }).where(eq(alertEvents.id, id));
}

/** A failed send is retried on the next pass unless `final` (e.g. the user blocks DMs) or after 3 tries. */
export async function markAlertFailed(env: Pick<CommandEnv, "db">, alert: PendingAlert, error: string, final: boolean): Promise<void> {
  const attempts = alert.attempts + 1;
  await env.db
    .update(alertEvents)
    .set({ attempts, error: error.slice(0, 500), status: final || attempts >= 3 ? "failed" : "pending" })
    .where(eq(alertEvents.id, alert.id));
}

export type { EventRow as AlertEventRow };
