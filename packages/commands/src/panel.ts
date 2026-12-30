/**
 * The pinned button panel: one message in a channel with a picture card on
 * top and icon-only buttons under it, so nobody has to type a slash command.
 *
 * - /panel posts it in the channel (and the bot pins it if it may).
 * - The card shows the house, the market's last 48 hours, the top three deals
 *   and, only if the person who posted it chose to, their gold.
 * - Each button answers privately (only the person who tapped sees it); the
 *   panel itself never changes except when it is redrawn: every hour and on 🔄.
 */
import { formatAge } from "@fgl/core";
import { panels, users } from "@fgl/db";
import { findDeals, planCaps, type PricePoint } from "@fgl/engine";
import type { MarketContext } from "@fgl/market";
import { eq } from "drizzle-orm";
import { getPortfolioView } from "./dashboard";
import { cid } from "./ids";
import { engineInputs, settingsFromPreferences, userMarket, type CommandEnv, type UserCtx } from "./handlers";
import { iconDataUri, panelCardSvg, renderCardPng, PANEL_W, type PanelCardData, type PanelCardDeal } from "./panel-card";
import { COLORS, type Control, type Reply } from "./render";

export type PanelRow = typeof panels.$inferSelect;

export const PANEL_FILE = "panel.png";
const PANEL_DEALS = 3;
const MARKET_HOURS = 48;
/** Items used for the market line: the ones with the most price points. */
const MARKET_ITEMS = 60;
/** How long the card waits for each item icon. */
const PANEL_ICON_WAIT_MS = 1500;

/** The buttons under the panel, each an icon and a word. All open private answers; none of them changes the panel. */
export function panelControls(panelId: number): Control[][] {
  const b = (id: string, emoji: string, label: string, style: "primary" | "secondary" | "success" = "secondary"): Control => ({ kind: "button", id, emoji, label, style });
  return [
    // First: the market board, where browsing starts (every category, then tap an item).
    [b(cid("m", "menu"), "🗂️", "Browse", "primary"), b(cid("m", "deals"), "💰", "Deals", "success"), b(cid("m", "portfolio"), "📦", "Portfolio"), b(cid("m", "craft", "opportunities"), "⚒️", "Crafts"), b(cid("m", "alerts", "view"), "🔔", "Alerts")],
    [b(cid("pS"), "🔍", "Search"), b(cid("m", "profit"), "📈", "Profit"), b(cid("m", "invest"), "🧭", "Plan"), b(cid("m", "settings", "view"), "⚙️", "Settings"), b(cid("pR", panelId), "🔄", "Refresh")],
    [b(cid("m", "deals", "vendor"), "🏪", "Vendor flips", "success")],
  ];
}

/**
 * Market line: for each hour, the median across busy items of price divided by
 * that item's own median over the window (1 = normal). Hours with too few
 * items are skipped.
 */
export function marketLine(histories: Iterable<readonly PricePoint[]>, end: Date, hours = MARKET_HOURS, maxItems = MARKET_ITEMS): number[] {
  const start = end.getTime() - hours * 3_600_000;
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  };
  const series = [...histories]
    .map((h) => h.filter((p) => p.minUnitPrice > 0 && p.observedAt.getTime() > start && p.observedAt.getTime() <= end.getTime()))
    .filter((h) => h.length >= 6)
    .sort((a, b) => b.length - a.length)
    .slice(0, maxItems);
  const buckets = new Map<number, number[]>();
  for (const h of series) {
    const typical = median(h.map((p) => p.minUnitPrice));
    for (const p of h) {
      const hour = Math.floor(p.observedAt.getTime() / 3_600_000);
      const list = buckets.get(hour) ?? [];
      list.push(p.minUnitPrice / typical);
      buckets.set(hour, list);
    }
  }
  const minItems = Math.min(3, series.length);
  return [...buckets.entries()]
    .filter(([, r]) => r.length >= Math.max(1, minItems))
    .sort(([a], [b]) => a - b)
    .map(([, r]) => median(r));
}

/** Centered moving average, so the small line shows the trend and not hour-to-hour noise. */
export function smooth(values: readonly number[], window: number): number[] {
  const half = Math.floor(window / 2);
  return values.map((_, i) => {
    const part = values.slice(Math.max(0, i - half), i + half + 1);
    return part.reduce((a, b) => a + b, 0) / part.length;
  });
}

async function ownerCtx(env: CommandEnv, ownerUserId: number): Promise<{ u: UserCtx; discordUserId: string } | null> {
  const [user] = await env.db.select().from(users).where(eq(users.id, ownerUserId));
  if (!user) return null;
  const { preferences, character } = await env.ledger.profile(user.id);
  return { u: { userId: user.id, preferences, character, settings: settingsFromPreferences(preferences), market: userMarket(env, preferences) }, discordUserId: user.discordUserId };
}

/** Everything the card shows, worked out for the panel's owner. */
export async function panelCardData(env: CommandEnv, u: UserCtx, discordUserId: string, showGold: boolean): Promise<{ data: PanelCardData; ctx: MarketContext; credits: { text: string; url: string }[] }> {
  const ctx = await u.market.context(env.now());
  const { dealInputs, cash, lookup } = await engineInputs(env, u, ctx);
  const caps = planCaps(cash, u.settings);
  const perDeal = Math.min(caps.budget, caps.positionCap || caps.budget);
  const found = ctx.freshness.actionable ? findDeals({ inputs: dealInputs, settings: u.settings, budget: perDeal, freshness: ctx.freshness, limit: 10 }).deals : [];
  const top = found.filter((d) => d.expectedProfit > 0 && d.confidence !== "low").slice(0, PANEL_DEALS);
  const icons = await Promise.all(top.map((d) => iconDataUri(env, d.itemId, PANEL_ICON_WAIT_MS)));
  const deals: PanelCardDeal[] = top.map((d, i) => ({ name: d.itemName, roiBps: d.roiBps, dot: d.confidence === "high" ? "good" : "watch", icon: icons[i] ?? null }));

  const end = ctx.snapshot?.observedAt ?? ctx.now;
  const market = smooth(marketLine(dealInputs.map((d) => d.history), end), 5);
  const goldCopper = showGold ? (await getPortfolioView(env, discordUserId)).portfolio.projected.netLiquidationValue : null;
  const credits = lookup.referenceSources.filter((p) => p.attribution.text).map((p) => ({ text: p.attribution.text, url: p.attribution.url }));
  const stale = ctx.snapshot && !ctx.freshness.actionable ? formatAge(ctx.now.getTime() - ctx.snapshot.observedAt.getTime()) : !ctx.snapshot ? "missing" : null;
  return {
    ctx,
    credits,
    data: {
      house: ctx.market.label,
      updated: new Intl.DateTimeFormat("en-US", { timeZone: u.preferences.timezone, hour: "numeric", minute: "2-digit" }).format(ctx.snapshot?.observedAt ?? ctx.now),
      goldCopper,
      market,
      deals,
      stale: stale === "missing" ? "not loaded yet" : stale,
      credit: `Prices: ${ctx.sourceLabel}`,
    },
  };
}

/** The panel message: picture, icon buttons and any required data-credit links. */
export async function panelReply(env: CommandEnv, row: PanelRow): Promise<Reply> {
  const owner = await ownerCtx(env, row.ownerUserId);
  if (!owner) return { ephemeral: false, embeds: [{ title: "This panel's owner is gone", description: "Post a new one with /panel.", color: COLORS.warn }] };
  const { data, credits } = await panelCardData(env, owner.u, owner.discordUserId, row.showGold);
  // Drawn at twice the size so it stays sharp on phone screens.
  const png = await renderCardPng(panelCardSvg(data), PANEL_W * 2);
  const reply: Reply = {
    ephemeral: false,
    embeds: png
      ? []
      : // No picture renderer: a short text card so the buttons still make sense.
        [{ title: `🪙 ${data.house}`, description: data.deals.map((d) => `${d.dot === "good" ? "🟢" : "🟡"} ${d.name} · +${((d.roiBps ?? 0) / 100).toFixed(0)}%`).join("\n") || "No deals right now.", color: COLORS.info, footer: data.credit ?? undefined }],
    files: png ? [{ name: PANEL_FILE, data: png }] : [],
    controls: panelControls(row.id),
  };
  // AHledger asks for a visible link wherever its data shows.
  const linked = credits.filter((c) => c.url);
  if (linked.length) reply.links = linked.slice(0, 2).map((c) => ({ label: c.text.slice(0, 80), url: c.url }));
  return reply;
}

/**
 * /panel: save (or replace) this channel's panel and return the message to post.
 * The bot posts `post.reply`, then records its message id with setPanelMessage.
 */
export async function createPanel(env: CommandEnv, u: UserCtx, channelId: string | undefined, guildId: string | null, showGold: boolean): Promise<Reply> {
  if (!channelId) return { ephemeral: true, embeds: [{ title: "Couldn't do that", description: "Run /panel in the channel where the panel should live.", color: COLORS.error }] };
  const [old] = await env.db.select().from(panels).where(eq(panels.channelId, channelId));
  let row: PanelRow;
  if (old) {
    [row] = (await env.db.update(panels).set({ ownerUserId: u.userId, showGold, guildId, messageId: null, createdAt: env.now() }).where(eq(panels.id, old.id)).returning()) as [PanelRow];
  } else {
    [row] = (await env.db.insert(panels).values({ channelId, guildId, ownerUserId: u.userId, showGold, createdAt: env.now() }).returning()) as [PanelRow];
  }
  const panel = await panelReply(env, row);
  return {
    ephemeral: true,
    embeds: [
      {
        title: "📌 Panel posted",
        description: [
          "Tap the icons under it. Answers are private to whoever taps.",
          showGold ? "🪙 Your gold shows on it for everyone in this channel. Run `/panel gold:False` to hide it." : "",
          "It redraws itself every hour.",
        ].filter(Boolean).join("\n"),
        color: COLORS.ok,
      },
    ],
    post: { reply: panel, panelId: row.id, replacesMessageId: old?.messageId ?? null },
  };
}

/** The bot posted the panel: remember where, so the hourly redraw can find it. */
export async function setPanelMessage(env: Pick<CommandEnv, "db" | "now">, panelId: number, messageId: string): Promise<void> {
  await env.db.update(panels).set({ messageId, refreshedAt: env.now() }).where(eq(panels.id, panelId));
}

/** 🔄 on a panel: redraw it in place. */
export async function refreshPanel(env: CommandEnv, panelId: number): Promise<Reply | null> {
  const [row] = await env.db.select().from(panels).where(eq(panels.id, panelId));
  if (!row) return null;
  const reply = await panelReply(env, row);
  await env.db.update(panels).set({ refreshedAt: env.now() }).where(eq(panels.id, panelId));
  return reply;
}

/** Every posted panel, for the hourly redraw. */
export async function postedPanels(env: Pick<CommandEnv, "db">): Promise<PanelRow[]> {
  return (await env.db.select().from(panels)).filter((p) => p.messageId);
}

/** The panel's message or channel is gone: stop redrawing it. */
export async function forgetPanel(env: Pick<CommandEnv, "db">, panelId: number): Promise<void> {
  await env.db.delete(panels).where(eq(panels.id, panelId));
}
