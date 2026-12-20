/**
 * Morning digest: one opt-in DM a day with your portfolio value, how your
 * watchlist moved since yesterday, and the best flips right now.
 *
 * - /alerts digest on:True hour:8 turns it on (8 AM in your /settings time zone).
 * - Stored as an alert rule with signal "digest" and params { hour, lastValueCopper }.
 * - checkDigests() runs with the hourly alert check. A user's digest is due in the
 *   first check at or after their hour (up to DIGEST_WINDOW_HOURS late), once per
 *   local day: the dedupe key is the user and their local date. It ignores quiet
 *   hours, since the user picked the time.
 */
import { toLocal } from "@fgl/core";
import { alertRules, items, users } from "@fgl/db";
import { buyoutLevels, findDeals, planCaps, type Deal, type PricePoint } from "@fgl/engine";
import type { MarketContext } from "@fgl/market";
import { and, eq, inArray } from "drizzle-orm";
import { ALERT_IDS, SIGNAL_BELOW, queueAlert } from "./alerts";
import { getPortfolioView } from "./dashboard";
import { engineInputs, settingsFromPreferences, userMarket, type CommandEnv, type UserCtx } from "./handlers";
import { COLORS, clip, confidence, g, gs, marketFooter, sellTime, signed, type EmbedField, type Reply } from "./render";

export const SIGNAL_DIGEST = "digest";
export const DEFAULT_DIGEST_HOUR = 8;
/** If the hourly check misses the digest hour (bot down, slow download), still send up to this many hours late. */
export const DIGEST_WINDOW_HOURS = 3;
const DIGEST_FLIPS = 3;
const DIGEST_WATCHES = 8;

type RuleRow = typeof alertRules.$inferSelect;

export interface DigestParams {
  hour: number;
  /** Portfolio value at the last digest, for the "since yesterday" line. */
  lastValueCopper?: number;
}

export function digestParams(rule: RuleRow | undefined): DigestParams {
  const p = (rule?.params ?? {}) as Partial<DigestParams>;
  return { hour: Number.isInteger(p.hour) ? p.hour! : DEFAULT_DIGEST_HOUR, lastValueCopper: typeof p.lastValueCopper === "number" ? p.lastValueCopper : undefined };
}

export function hourLabel(h: number): string {
  const suffix = h < 12 ? "AM" : "PM";
  const twelve = h % 12 === 0 ? 12 : h % 12;
  return `${twelve} ${suffix}`;
}

/** The user's local date (YYYY-MM-DD) when the digest is due now, else null. */
export function digestDue(now: Date, timeZone: string, hour: number): string | null {
  const l = toLocal(now, timeZone);
  const late = (l.hour - hour + 24) % 24;
  if (late >= DIGEST_WINDOW_HOURS) return null;
  // Due just after midnight for a late-evening hour: the digest belongs to the previous day.
  const day = l.hour < hour ? new Date(now.getTime() - 24 * 60 * 60_000) : now;
  const d = l.hour < hour ? toLocal(day, timeZone) : l;
  return `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
}

/** Turn the digest on or off, or change its hour. */
export async function setDigest(env: Pick<CommandEnv, "db">, userId: number, enabled: boolean, hour?: number): Promise<RuleRow> {
  const [existing] = await env.db.select().from(alertRules).where(and(eq(alertRules.userId, userId), eq(alertRules.signal, SIGNAL_DIGEST)));
  const params: DigestParams = { ...digestParams(existing), ...(hour !== undefined ? { hour } : {}) };
  if (existing) {
    const [row] = await env.db.update(alertRules).set({ enabled, params: params as unknown as Record<string, unknown> }).where(eq(alertRules.id, existing.id)).returning();
    return row!;
  }
  const [row] = await env.db
    .insert(alertRules)
    .values({ userId, signal: SIGNAL_DIGEST, params: params as unknown as Record<string, unknown>, enabled, cooldownMinutes: 0 })
    .returning();
  return row!;
}

// ---------------------------------------------------------------------------
// Building the digest
// ---------------------------------------------------------------------------

/** Lowest price about 24 hours before the snapshot (the nearest point within 20-28h back). */
function priceDayAgo(history: PricePoint[], at: Date): number | null {
  const target = at.getTime() - 24 * 60 * 60_000;
  let best: PricePoint | null = null;
  for (const p of history) {
    const diff = Math.abs(p.observedAt.getTime() - target);
    if (diff > 4 * 60 * 60_000 || !(p.minUnitPrice > 0)) continue;
    if (!best || diff < Math.abs(best.observedAt.getTime() - target)) best = p;
  }
  return best?.minUnitPrice ?? null;
}

function pctChange(now: number, before: number): string {
  const p = Math.round(((now - before) / before) * 100);
  if (p === 0) return "→ flat";
  return p > 0 ? `▲ ${p}%` : `▼ ${Math.abs(p)}%`;
}

async function watchlistField(env: CommandEnv, u: UserCtx, ctx: MarketContext, watches: RuleRow[]): Promise<EmbedField | null> {
  if (!watches.length) return null;
  const ids = watches.map((w) => w.itemId!).filter(Boolean);
  const names = new Map((await env.db.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, ids))).map((r) => [r.id, r.name]));
  const history = await u.market.history(ctx, ids);
  const rows: { line: string; hit: boolean; move: number }[] = [];
  for (const w of watches) {
    const target = Number((w.params as { targetCopper?: number }).targetCopper ?? 0);
    const price = buyoutLevels(await u.market.book(ctx, w.itemId!))[0]?.unitPrice ?? null;
    const name = names.get(w.itemId!) ?? `Item ${w.itemId}`;
    if (price === null) {
      rows.push({ line: `⚪ **${name}** · none listed · target ${g(target)}`, hit: false, move: 0 });
      continue;
    }
    const before = ctx.snapshot ? priceDayAgo(history.get(w.itemId!) ?? [], ctx.snapshot.observedAt) : null;
    const hit = price <= target;
    const move = before ? Math.abs(price - before) / before : 0;
    rows.push({
      line: `${hit ? "🟢" : "•"} **${name}** ${g(price)}${before ? ` (${pctChange(price, before)})` : ""} · target ${g(target)}${hit ? " **hit**" : ""}`,
      hit,
      move,
    });
  }
  // Items at their target first, then the biggest movers.
  rows.sort((a, b) => Number(b.hit) - Number(a.hit) || b.move - a.move);
  const shown = rows.slice(0, DIGEST_WATCHES).map((r) => r.line);
  if (rows.length > shown.length) shown.push(`_…and ${rows.length - shown.length} more. /watch list shows them all._`);
  return { name: "👀 Watchlist since yesterday", value: clip(shown.join("\n")) };
}

async function bestFlips(env: CommandEnv, u: UserCtx, ctx: MarketContext): Promise<{ deals: Deal[]; perDeal: number }> {
  const { dealInputs, cash } = await engineInputs(env, u, ctx);
  const caps = planCaps(cash, u.settings);
  const perDeal = Math.min(caps.budget, caps.positionCap || caps.budget);
  const found = findDeals({ inputs: dealInputs, settings: u.settings, budget: perDeal, freshness: ctx.freshness, limit: 10 });
  return { deals: found.deals.filter((d) => d.expectedProfit > 0 && d.confidence !== "low").sort((x, y) => y.expectedProfit - x.expectedProfit).slice(0, DIGEST_FLIPS), perDeal };
}

function flipLine(d: Deal): string {
  const sell = d.kind === "vendor" ? `vendor at ${g(d.targetUnitPrice)}` : `list at ${g(d.targetUnitPrice)} · ${sellTime(d.expectedDays)}`;
  return `**${d.itemName}** · **${signed(d.expectedProfit)}** ${confidence(d.confidence)}\n  🛒 ${d.buyQuantity} at ≤ ${g(d.maxUnitPrice)} → 🏷️ ${sell}`;
}

/** Render one user's digest. Exported for tests and previews. */
export async function buildDigest(env: CommandEnv, u: UserCtx, discordUserId: string, ctx: MarketContext, rule: RuleRow, watches: RuleRow[]): Promise<{ reply: Reply; valueCopper: number }> {
  const view = await getPortfolioView(env, discordUserId);
  const p = view.portfolio;
  const value = p.projected.netLiquidationValue;
  const last = digestParams(rule).lastValueCopper;
  const change = last !== undefined && last !== value ? ` (${signed(value - last)} since the last digest)` : "";

  const fields: EmbedField[] = [
    {
      name: "📒 Portfolio",
      value: [
        `Worth about **${gs(value)}**${change}`,
        `💵 Cash ${g(p.cash)} · 📦 ${p.positions.length} item${p.positions.length === 1 ? "" : "s"} held · ⏳ ${signed(p.projected.unrealizedPnl)} unrealized`,
      ].join("\n"),
    },
  ];
  const watch = await watchlistField(env, u, ctx, watches);
  if (watch) fields.push(watch);

  if (ctx.freshness.actionable) {
    const { deals, perDeal } = await bestFlips(env, u, ctx);
    fields.push({
      name: deals.length ? `💰 Best flips (up to ${gs(perDeal)} each)` : "💰 Best flips",
      value: deals.length ? clip(deals.map(flipLine).join("\n")) : "Nothing worth it right now. I'll keep looking.",
    });
  } else {
    fields.push({ name: "💰 Best flips", value: `Skipped: market data is ${ctx.freshness.status}, so prices may have moved.` });
  }

  const reply: Reply = {
    ephemeral: false,
    embeds: [
      {
        title: digestParams(rule).hour < 12 ? "☀️ Good morning! Your market digest" : "📰 Your daily market digest",
        description: watches.length ? "Prices move fast: check in game before you buy." : "Add items to watch with `/watch add` and they'll show up here.",
        color: COLORS.info,
        fields,
        footer: marketFooter(ctx, u.preferences.timezone),
      },
    ],
    controls: [[{ kind: "button", id: ALERT_IDS.stop(rule.id), label: "Turn off digest", emoji: "🔕", style: "secondary" }]],
  };
  return { reply, valueCopper: value };
}

// ---------------------------------------------------------------------------
// The hourly check
// ---------------------------------------------------------------------------

export interface DigestCheckResult {
  queued: number;
  skipped: { userId: number; reason: string }[];
}

/** Queue today's digest for everyone whose digest hour has come. Safe to run more than once an hour. */
export async function checkDigests(env: CommandEnv, now: Date = env.now()): Promise<DigestCheckResult> {
  const rules = await env.db.select().from(alertRules).where(and(eq(alertRules.signal, SIGNAL_DIGEST), eq(alertRules.enabled, true)));
  const result: DigestCheckResult = { queued: 0, skipped: [] };
  const contexts = new Map<string, MarketContext>();

  for (const rule of rules) {
    const [user] = await env.db.select().from(users).where(eq(users.id, rule.userId));
    if (!user) continue;
    if (env.allowedUserIds.length && !env.allowedUserIds.includes(user.discordUserId)) {
      result.skipped.push({ userId: rule.userId, reason: "not on the user allowlist" });
      continue;
    }
    const { preferences, character } = await env.ledger.profile(rule.userId);
    const params = digestParams(rule);
    const day = digestDue(now, preferences.timezone, params.hour);
    if (!day) continue;
    if (rule.snoozedUntil && rule.snoozedUntil > now) continue;

    const market = userMarket(env, preferences);
    let ctx = contexts.get(market.descriptor.key);
    if (!ctx) {
      ctx = await market.context(now);
      contexts.set(market.descriptor.key, ctx);
    }
    if (!ctx.snapshot) {
      result.skipped.push({ userId: rule.userId, reason: "no market data" });
      continue;
    }
    const u: UserCtx = { userId: rule.userId, preferences, character, settings: settingsFromPreferences(preferences), market };
    const watches = await env.db.select().from(alertRules).where(and(eq(alertRules.userId, rule.userId), eq(alertRules.signal, SIGNAL_BELOW)));
    const { reply, valueCopper } = await buildDigest(env, u, user.discordUserId, ctx, rule, watches.filter((w) => w.itemId !== null));
    const queued = await queueAlert(env, {
      createdAt: now,
      userId: rule.userId,
      ruleId: rule.id,
      signal: SIGNAL_DIGEST,
      marketKey: ctx.market.key,
      snapshotId: ctx.snapshot.id,
      dedupeKey: `digest:${rule.userId}:${day}`,
      payload: reply,
    });
    if (queued) {
      result.queued++;
      await env.db
        .update(alertRules)
        .set({ lastFiredAt: now, params: { ...params, lastValueCopper: valueCopper } as unknown as Record<string, unknown> })
        .where(eq(alertRules.id, rule.id));
    }
  }
  return result;
}
