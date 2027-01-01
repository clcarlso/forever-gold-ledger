import { FOREVER_US_MARKETS, MoneyError, formatAge, formatLocal, isValidTimeZone, marketByKey, marketFor, parseMoney, type MarketDescriptor } from "@fgl/core";
import type { Db } from "@fgl/db";
import {
  ahCut,
  backtestDeals,
  analyzeDepth,
  DEFAULT_TRADING_SETTINGS,
  HEALTH_LABELS,
  SECTOR_LABELS,
  type EconomyReport,
  findCraftOpportunities,
  findDeals,
  findVendorFlips,
  planCaps,
  liquidity,
  planInvestment,
  priceSignals,
  hourRange,
  priceTiming,
  priceTrend,
  sparkline,
  indicators,
  weekdayName,
  salesBars,
  trustTip,
  markupTip,
  viewItemMarket,
  type BacktestResult,
  type BacktestTrade,
  type DealInput,
  type PriceSignals,
  type PriceTiming,
  type PriceTrend,
  type RecipeInfo,
  type SalesSummary,
  type TradingSettings,
} from "@fgl/engine";
import { DEFAULT_STARTING_BANKROLL, Ledger, LedgerError, type CharacterRow, type OpResult, type PreferencesRow } from "@fgl/ledger";
import { CharacterNotFoundError, characterSlug, countSnapshots, findMissingHours, getItems, getRecipes, policyFor, rankItems, resolveItem, searchItems, type CharacterSnapshot, type CharacterSource, type ItemIconCache, type ItemRow, type MarketContext, type MarketService, type ProviderId, type ProviderPolicy, type GearSource, type ItemDetailSource, type QuestSource, type VendorPriceSource } from "@fgl/market";
import { findCommand } from "./spec";
import { browse, marketBoard, withCategory, withStats } from "./browse";
import { alertsCommand, handleAlertComponent, isAlertComponent, watchCommand } from "./alerts";
import { characterCommand, itemSourceReply, questChainReply, sourceChoices, sourceCommand } from "./character";
import { getPortfolioView } from "./dashboard";
import { cid } from "./ids";
import { withNextSteps } from "./next-steps";
import { searchForm } from "./interactions";
import { trendPng } from "./chart";
import { timingPng } from "./timing-chart";
import { economyPng } from "./economy-chart";
import { depthFields } from "./depth-render";
import { helpCard, helpOverview } from "./help";
import { createPanel } from "./panel";
import { handleSetupComponent, isSetupComponent, SETUP_START, setupStart, withWelcome } from "./setup";
import { COLORS, clip, confidence, dots, errorReply, g, gs, marketFooter, pct, roi, sellTime, shareButton, shareChoiceButton, signed, type Control, type Embed, type EmbedField, type ModalSpec, type Reply } from "./render";
import { dealTips, profitLine, tip } from "./render";
import { CARD, WIDE_W, iconImages, messageCard, renderCardPng } from "./card";
import { buyMeter, plan as tradePlan, tabRow, TAB_TITLE, type StockTab } from "./stock";
import { PAGE_HEADER_H, bookPanelSvg, chartPageSvg, depthPageSvg, planPageSvg, signalsPageSvg } from "./item-pages";
import { dashboardSvg, type DashboardSection } from "./price-board";
import { DEALS_ON_CARD, INVEST_ON_CARD, investCardSvg, type InvestBucket, dealsCardSvg, portfolioCardSvg, priceCardSvg, type PriceCardData, type PriceRead } from "./reply-cards";

export interface Caller {
  discordUserId: string;
  displayName?: string;
  guildId: string | null;
  /** Channel the command was used in (only /panel needs it). */
  channelId?: string;
}

export interface CommandEnv {
  db: Db;
  market: MarketService;
  ledger: Ledger;
  now: () => Date;
  dashboardUrl?: string;
  /** Empty list = no guild restriction (only sensible for local testing). */
  allowedGuildIds: string[];
  allowedUserIds: string[];
  /** Called when a user switches to a house with no listings yet (the bot downloads it at once). */
  onMarketSelected?: (market: MarketService) => void;
  /** Blizzard character profiles for /settings character (needs a Blizzard client). */
  characters?: CharacterSource;
  /** Defaults for a newly created character (e.g. recipes known in the fixture). */
  defaultCharacter?: Partial<Pick<CharacterRow, "name" | "level" | "className" | "professions" | "knownRecipeIds">>;
  /** Item icons from Blizzard's item media API (needs a Blizzard client). */
  icons?: ItemIconCache;
  /** Where vendor sell prices are downloaded from (unset = off). */
  vendorPrices?: VendorPriceSource;
  /** Quests and item sources for /source (unset = off). */
  quests?: QuestSource;
  /** Gear stats for upgrades (unset = off). */
  gear?: GearSource;
  /** Exact stats of one item from Blizzard, to confirm upgrades. */
  itemDetails?: ItemDetailSource;
  /** Downloads icon images for the picture cards (tests pass a stub). Default: global fetch. */
  fetchIcon?: typeof fetch;
}

export type OptionValue = string | number | boolean | undefined;

export interface Invocation {
  name: string;
  subcommand?: string;
  options: Record<string, OptionValue>;
  /** Discord interaction id: the idempotency key for ledger writes. */
  interactionId: string;
  caller: Caller;
  /**
   * Render a copy to post in the channel: "safe" leaves out the player's gold
   * and ledger, "full" shows everything. Unset for the player's own view.
   */
  share?: "safe" | "full";
  /**
   * "full" shows every number and source as text (the 📋 button). Unset: the
   * picture-first card, one image and one short line.
   */
  view?: "full" | StockTab;
}

export class UserError extends Error {}

export function authorize(env: Pick<CommandEnv, "allowedGuildIds" | "allowedUserIds">, caller: Caller): { ok: true } | { ok: false; reason: string } {
  if (env.allowedUserIds.length && !env.allowedUserIds.includes(caller.discordUserId)) {
    return { ok: false, reason: "You are not on this bot's user allowlist." };
  }
  if (env.allowedGuildIds.length) {
    if (!caller.guildId) return { ok: false, reason: "Use this bot inside the allowed server, not in DMs." };
    if (!env.allowedGuildIds.includes(caller.guildId)) return { ok: false, reason: "This server is not on the bot's allowlist." };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Option helpers
// ---------------------------------------------------------------------------

function str(inv: Invocation, name: string): string | undefined {
  const v = inv.options[name];
  return v === undefined || v === null || v === "" ? undefined : String(v);
}
function reqStr(inv: Invocation, name: string): string {
  const v = str(inv, name);
  if (v === undefined) throw new UserError(`Missing option: ${name}`);
  return v;
}
function int(inv: Invocation, name: string): number | undefined {
  const v = inv.options[name];
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new UserError(`${name} must be a whole number`);
  return n;
}
function reqInt(inv: Invocation, name: string): number {
  const v = int(inv, name);
  if (v === undefined) throw new UserError(`Missing option: ${name}`);
  return v;
}
function num(inv: Invocation, name: string): number | undefined {
  const v = inv.options[name];
  if (v === undefined || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new UserError(`${name} must be a number`);
  return n;
}
function money(inv: Invocation, name: string): number | undefined {
  const v = str(inv, name);
  return v === undefined ? undefined : parseMoney(v);
}
function reqMoney(inv: Invocation, name: string): number {
  const v = money(inv, name);
  if (v === undefined) throw new UserError(`Missing option: ${name}`);
  return v;
}
function bool(inv: Invocation, name: string): boolean {
  const v = inv.options[name];
  return v === true || v === "true";
}

export function settingsFromPreferences(p: PreferencesRow): TradingSettings {
  return {
    ...DEFAULT_TRADING_SETTINGS,
    ahCutBps: p.ahCutBps,
    targetRoiBps: p.targetRoiBps,
    expenseAllowanceBps: p.expenseAllowanceBps,
    reserveBps: p.reserveBps,
    positionCapBps: p.positionCapBps,
    craftBudget: p.craftBudgetCopper,
    demandShareBps: p.demandShareBps,
  };
}

export async function itemOrExplain(env: CommandEnv, query: string): Promise<ItemRow> {
  const r = await resolveItem(env.db, query);
  if (r.kind === "found") return r.item;
  if (r.kind === "not-found") throw new UserError(`No item matches "${query}".`);
  throw new UserError(`"${query}" matches several items. Pick one from the autocomplete list or use the item ID:\n${r.options.map((o) => `• ${o.name} (ID ${o.id})`).join("\n")}`);
}

async function recipeOrExplain(env: CommandEnv, query: string): Promise<RecipeInfo> {
  const recipes = await getRecipes(env.db);
  const q = query.trim().toLowerCase();
  const byId = /^\d+$/.test(q) ? recipes.find((r) => r.id === Number(q)) : undefined;
  if (byId) return byId;
  const exact = recipes.filter((r) => r.name.toLowerCase() === q);
  if (exact.length === 1) return exact[0]!;
  const partial = recipes.filter((r) => r.name.toLowerCase().includes(q));
  if (partial.length === 1) return partial[0]!;
  if (partial.length === 0) throw new UserError(`No recipe matches "${query}".`);
  throw new UserError(`"${query}" matches several recipes:\n${partial.map((r) => `• ${r.name} (ID ${r.id})`).join("\n")}`);
}

export interface UserCtx {
  userId: number;
  /** The auction house this user picked in /settings (default: the bot's market). */
  market: MarketService;
  preferences: PreferencesRow;
  character: CharacterRow;
  settings: TradingSettings;
}

export async function userCtx(env: CommandEnv, caller: Caller): Promise<UserCtx> {
  const user = await env.ledger.ensureUser(caller.discordUserId, { displayName: caller.displayName, character: env.defaultCharacter });
  const { preferences, character } = await env.ledger.profile(user.id);
  return { userId: user.id, preferences, character, settings: settingsFromPreferences(preferences), market: userMarket(env, preferences) };
}

/** The market service for the house a user picked; unknown keys fall back to the bot's market. */
export function userMarket(env: Pick<CommandEnv, "market">, preferences: Pick<PreferencesRow, "marketKey">): MarketService {
  const m = marketByKey(preferences.marketKey);
  return m ? env.market.forMarket(m) : env.market;
}

function writeMeta(inv: Invocation, notes?: string) {
  return { interactionId: inv.interactionId, source: "discord" as const, occurredAt: undefined, notes };
}

function duplicateNote(r: OpResult): string {
  return r.duplicate ? "\n\n_This interaction was already recorded; nothing was applied twice._" : "";
}

type Credit = { text: string; url: string } | null | undefined;

/** Provider credits (AHledger requires a visible link wherever its data is shown). */
export function creditsField(credits: Credit[]): EmbedField | null {
  const seen = new Map<string, string>();
  for (const c of credits) if (c && c.text && !seen.has(c.text)) seen.set(c.text, c.url);
  if (!seen.size) return null;
  return { name: "Data credits", value: [...seen].map(([text, url]) => (url ? `[${text}](${url})` : text)).join(" · ") };
}

function referenceCredits(sources: ProviderPolicy[]): Credit[] {
  return sources.map((p) => (p.attribution.text ? { text: p.attribution.text, url: p.attribution.url } : null));
}

/** How long a reply waits for an icon it hasn't cached yet; the fetch keeps going for next time. */
export const ICON_WAIT_MS = 800;

/** Put the item's icon on the reply's first embed (top right). No icon source or no icon = unchanged. */
async function withIcon(env: CommandEnv, reply: Reply, itemId: number | undefined): Promise<Reply> {
  const embed = reply.embeds[0];
  if (!env.icons || itemId === undefined || !embed) return reply;
  const url = await env.icons.within(itemId, ICON_WAIT_MS);
  if (url) embed.thumbnail = url;
  return reply;
}

/** Start fetching icons for items a reply's buttons may open next (no waiting). */
function warmIcons(env: CommandEnv, itemIds: number[]): void {
  if (env.icons) for (const id of itemIds) void env.icons.iconUrl(id);
}

function withDashboard(env: CommandEnv, reply: Reply): Reply {
  if (env.dashboardUrl) reply.links = [...(reply.links ?? []), { label: "Open dashboard", url: env.dashboardUrl }];
  return reply;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function providerLines(env: CommandEnv, now: Date): Promise<string> {
  const rows = await env.market.providerStatuses(now);
  return rows.length ? rows.map((r) => `${r.ok ? "✅" : "⚠️"} **${r.label}** · ${r.mode}\n${r.detail}`).join("\n") : "None configured";
}

async function ping(env: CommandEnv): Promise<Reply> {
  const ctx = await env.market.context(env.now());
  const snapshots = await countSnapshots(env.db, ctx.market.id, env.market.ignoredProviders);
  return {
    ephemeral: true,
    embeds: [
      {
        title: "🏓 Pong",
        description: dots(`✅ Database OK (${snapshots} snapshot${snapshots === 1 ? "" : "s"})`, `${ctx.freshness.actionable ? "🟢" : "🟠"} Market data ${ctx.freshness.status}`) + `\n${ctx.freshness.explanation}`,
        color: ctx.freshness.actionable ? COLORS.ok : COLORS.warn,
        fields: [{ name: "Providers", value: await providerLines(env, ctx.now) }],
        footer: marketFooter(ctx, "America/Chicago"),
      },
    ],
  };
}

async function itemPicker(env: CommandEnv, query: string, qty: number): Promise<Reply> {
  const rows = await searchItems(env.db, query, 25);
  return {
    ephemeral: true,
    embeds: [{ title: `🔎 ${rows.length}${rows.length === 25 ? "+" : ""} items match "${clip(query, 60)}"`, description: "Pick one below, or search again with more of the name.", color: COLORS.info }],
    controls: [
      [{ kind: "select", id: cid("pk", qty), placeholder: "Choose an item", options: rows.map((r) => ({ label: clip(r.name, 100), value: String(r.id), description: `Item ${r.id}` })) }],
      [{ kind: "button", id: cid("s"), label: "Search again", emoji: "🔎", style: "secondary" }],
    ],
  };
}

const TREND_DAYS = 30;
const PRICE_CHART = "price-trend.png";

const VERDICT_LABEL: Record<PriceTrend["verdict"], string> = {
  "very-cheap": "🟢 **Very cheap right now**",
  cheap: "🟢 **Cheap right now**",
  normal: "⚪ **Normal price**",
  pricey: "🔴 **Pricey right now**",
  "very-pricey": "🔴 **Very pricey right now**",
  unknown: "⏳ **No verdict yet**",
};

/** "30 days", "3 days", "14 hours": how much history the trend covers. */
function trendSpan(t: PriceTrend): string {
  return t.spanHours >= 48 ? `${Math.round(t.spanHours / 24)} days` : `${Math.max(1, Math.round(t.spanHours))} hours`;
}

/** Daily text chart, normal price and range, and the week's change. */
function trendText(t: PriceTrend): string {
  const days = t.daily.slice(-Math.max(1, Math.ceil(t.spanHours / 24)));
  const out: string[] = [];
  if (days.length >= 3) out.push(`\`${sparkline(days)}\` daily`);
  out.push(dots(`Normal **${g(t.median!)}**`, `usual ${g(t.p25!)} to ${g(t.p75!)}`));
  out.push(
    dots(
      t.change7dBps !== null && `7 days ${t.change7dBps >= 0 ? "▲" : "▼"} ${Math.abs(t.change7dBps / 100).toFixed(0)}%`,
      `${t.samples} hourly prices`,
    ),
  );
  return out.join("\n");
}

const SIGNAL_LABEL: Record<PriceSignals["signal"], string> = {
  "buy-dip": "🟢 **Buy signal**",
  falling: "🟠 **Dip, but falling**",
  "sell-high": "💰 **Sell signal**",
  "in-range": "⚪ **No signal**",
  unknown: "⏳ **No signal yet**",
};

const VOLATILITY_TEXT: Record<PriceSignals["volatility"]["level"], (pct: string) => string> = {
  steady: (p) => `🧊 Steady: moves about ${p} a day`,
  moderate: (p) => `〰️ Some swing: about ${p} a day`,
  swingy: (p) => `🎢 Swingy: about ${p} a day, more risk and more reward`,
  wild: (p) => `🌋 Wild: about ${p} a day, risky to hold`,
  unknown: () => "",
};

const DIRECTION_TEXT: Record<PriceSignals["averages"]["direction"], string> = { up: "▲ heading up", down: "▼ heading down", flat: "▶ holding level", unknown: "" };

/** Buy/sell signal, volatility, floor and ceiling, and moving averages. */
function signalsText(s: PriceSignals): string {
  const out = [`${SIGNAL_LABEL[s.signal]}: ${s.reason}`];
  const { dailySwingBps, level } = s.volatility;
  if (dailySwingBps !== null) out.push(VOLATILITY_TEXT[level](`${Math.max(1, Math.round(dailySwingBps / 100))}%`));
  if (s.levels.support !== null && s.levels.resistance !== null) out.push(dots(`Floor **${g(s.levels.support)}**`, `Ceiling **${g(s.levels.resistance)}**`));
  const { ma24h, ma7d, direction } = s.averages;
  if (ma24h !== null && ma7d !== null) out.push(dots(`24h avg ${g(ma24h)}`, `7d avg ${g(ma7d)}`, DIRECTION_TEXT[direction]));
  return out.join("\n");
}

/** "~0.4", "~12", "~1,240": units per day. */
function perDay(n: number): string {
  return `~${n < 10 ? (Math.round(n * 10) / 10).toString() : Math.round(n).toLocaleString("en-US")}`;
}

/** "▲ 25% busier" / "▼ 30% slower" for the last 24 hours against the days before. */
function salesChange(bps: number | null): string | null {
  if (bps === null) return null;
  const p = Math.round(Math.abs(bps) / 100);
  if (p < 5) return "steady";
  return bps > 0 ? `▲ ${p}% busier today` : `▼ ${p}% slower today`;
}

/** "~3 hours", "~2 days", "~3 weeks", "over 2 months": a time to sell. */
function sellIn(days: number): string {
  const hours = days * 24;
  if (hours < 1) return "under an hour";
  if (hours < 36) return `~${Math.round(hours)} hour${Math.round(hours) === 1 ? "" : "s"}`;
  if (days < 14) return `~${Math.round(days)} days`;
  if (days < 60) return `~${Math.round(days / 7)} weeks`;
  return "over 2 months";
}

const LIQUIDITY_DOT = { "Sells fast": "🟢", Steady: "🟡", Slow: "🟠", "Very slow": "🔴" } as const;

/** Headline line for the description: sales are the first thing after the cost. */
function salesHeadline(s: SalesSummary): string {
  if (s.perDay === null) return "🛒 Sales per day: counting (needs a few hourly scans)";
  return `🛒 ${dots(`**${perDay(s.perDay)} sold/day**`, salesChange(s.changeBps))}`;
}

/** The sales field: rate, trend, daily bars, sale price, days of supply. Always labelled an estimate. */
function salesField(s: SalesSummary, listed: number, qty: number): EmbedField {
  const lines: string[] = [];
  if (s.perDay === null) {
    lines.push(
      s.coveredHours > 0
        ? `⏳ ${Math.floor(s.coveredHours)} of 6 hours counted so far.`
        : "⏳ Counting starts once two hourly scans in a row are stored.",
    );
  } else {
    lines.push(dots(`**${perDay(s.perDay)}/day** over ${s.coveredHours >= 48 ? `${Math.round(s.coveredHours / 24)} days` : `${Math.round(s.coveredHours)} hours`}`, s.coveredHours > 30 && s.perDay24h !== null && `last 24h ${perDay(s.perDay24h)}`));
    const withData = s.daily.filter((d) => d !== null).length;
    lines.push(dots(withData >= 3 && `\`${salesBars(s.daily)}\` daily`, s.avgSalePrice !== null && `sold around ${g(s.avgSalePrice)}`));
    // Liquidity: how fast this market turns over, and how long your units would take.
    const liq = liquidity(s.perDay, listed, qty);
    if (liq && liq.frontDays !== null) {
      lines.push(dots(`${LIQUIDITY_DOT[liq.label]} **${liq.label}** (liquidity ${liq.score}/100)`, listed > 0 && `${listed.toLocaleString("en-US")} listed = ${sellIn(liq.supplyDays!)} of sales`));
      lines.push(`Your ${qty.toLocaleString("en-US")} sell in **${sellIn(liq.frontDays)}** if cheapest${listed > 0 ? `, ${sellIn(liq.behindDays!)} behind everyone listed now` : ""}`);
    } else if (liq) lines.push("🔴 **No sales seen yet**: may be slow to sell.");
  }
  lines.push("_Estimate: listings gone between hourly scans before they could expire. Cancels count too._");
  return { name: "🛒 Sales (estimate)", value: lines.filter(Boolean).join("\n") };
}

async function price(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const query = reqStr(inv, "item");
  const qty = int(inv, "quantity") ?? 1;
  if (qty <= 0) throw new UserError("quantity must be at least 1");
  // One step: show the best match right away; other close matches become buttons.
  const ranked = await rankItems(env.db, query, 5);
  if (!ranked.length) {
    return { ...errorReply(`No item matches "${query}". Try fewer words, e.g. "copper" instead of "copper bar x20".`), controls: [[{ kind: "button", id: cid("s"), label: "Search again", emoji: "🔎", style: "secondary" }]] };
  }
  const item = ranked[0]!.item;
  const others = ranked.slice(1).filter((r) => r.score >= 50);
  const guessed = ranked[0]!.score < 100 && (others.length > 0 || ranked[0]!.score < 90);
  const ctx = await u.market.context(env.now());
  const { quote, view, book } = await u.market.quote(ctx, item.id, qty);
  // Without stored listings there is no book to walk: say so instead of showing an empty book.
  const listings = ctx.snapshot !== null;
  const lines: string[] = [];
  if (!listings) lines.push("Cost needs every auction listing (a Blizzard snapshot). Live prices are under Sources.");
  else if (quote.filled === 0) lines.push("Nothing listed with a buyout.");
  else if (quote.shortfall > 0) lines.push(`Only **${quote.filled}** for sale: **${g(quote.totalCost)}** total. The other ${quote.shortfall} can't be bought.`);
  else lines.push(`**${g(quote.totalCost)}** total`, dots(`avg ${g(quote.averageUnitPrice!)}`, qty > 1 && `last unit ${g(quote.marginalUnitPrice!)}`));
  const fields: EmbedField[] = [];
  if (listings)
    fields.push(
      { name: "Lowest", value: quote.lowestUnitPrice !== null ? g(quote.lowestUnitPrice) : "none", inline: true },
      { name: "Typical", value: view.history.median !== null ? g(view.history.median) : "unknown", inline: true },
      { name: "Listed", value: `${quote.availableQuantity.toLocaleString("en-US")} in ${quote.listingCount} listing${quote.listingCount === 1 ? "" : "s"}`, inline: true },
    );
  // Estimated sales from listings that vanished between stored snapshots.
  const sales = listings ? await u.market.sales(ctx, item.id) : null;
  const salesInfo = sales ? salesField(sales, quote.availableQuantity, qty) : null;
  if (sales && salesInfo) {
    lines.push(salesHeadline(sales));
    fields.push(salesInfo);
  }
  // 30 days of hourly lowest prices (Blizzard lets us keep 30 days): verdict, text trend and chart.
  const history = listings ? await u.market.trendHistory(ctx, item.id, TREND_DAYS) : [];
  const trend = listings ? priceTrend(history, quote.lowestUnitPrice, { days: TREND_DAYS }) : null;
  const signals = listings ? priceSignals(history, quote.lowestUnitPrice, { days: TREND_DAYS }) : null;
  if (trend && trend.samples >= 2) {
    if (trend.current !== null) {
      // A cheap lowest price may be one stray listing: say how many units it covers.
      const first = quote.fills[0];
      const few = trend.verdict.endsWith("cheap") && first && first.quantity < qty ? ` Only ${first.quantity} at ${g(first.unitPrice)}.` : "";
      lines.unshift(`${VERDICT_LABEL[trend.verdict]}: ${trend.reason}${few}`);
    }
    const typical = fields.find((f) => f.name === "Typical");
    if (typical && trend.median !== null) typical.value = g(trend.median);
    const hint = timingHint(priceTiming(trend.points, u.preferences.timezone));
    fields.push({ name: `📈 Last ${trendSpan(trend)}`, value: [trendText(trend), hint].filter(Boolean).join("\n") });
    if (signals && signals.current !== null) fields.push({ name: "📊 Signals", value: signalsText(signals) });
  } else if (listings || view.history.samples) {
    fields.push({ name: `📈 Last ${TREND_DAYS} days`, value: "No history yet. A price is stored every hour; the chart appears after two." });
  }
  // Order book, spread and competition go right after the price summary.
  const depthAt = fields.length;
  if (quote.fills.length > 1) fields.push({ name: "What you'd buy", value: clip(quote.fills.map((f) => `${f.quantity} × ${g(f.unitPrice)}`).join(" · ")) });
  // With live sources and no stored listings, the first line already says what is missing.
  const warnings: string[] = [];
  if (!(ctx.freshness.actionable || (!listings && u.market.liveProviders.length))) warnings.push(`⚠️ ${ctx.freshness.explanation}`);
  let consensus: number | null = null;
  if (u.market.liveProviders.length) {
    const sel = await u.market.observeItem(ctx, item.id);
    consensus = sel.crossCheck.consensus ?? sel.chosen?.observation.typicalPrice ?? null;
    const srcLines = sel.assessed.map((a) => {
      const o = a.observation;
      const label = policyFor(o.provider as ProviderId).label;
      const head = `${sel.chosen === a ? "▶ " : ""}${o.itemUrl ? `[${label}](${o.itemUrl})` : `**${label}**`}`;
      const parts = dots(
        o.minUnitPrice !== null && `lowest ${g(o.minUnitPrice)}${o.quantity !== null ? ` (${o.quantity.toLocaleString("en-US")} listed)` : ""}`,
        o.typicalPrice !== null && `typical ${g(o.typicalPrice)}`,
        o.soldPerDay !== null && `~${Math.round(o.soldPerDay).toLocaleString("en-US")} sold/day`,
        `${formatAge(a.ageMs)} old${a.stale ? " ⚠️ stale" : ""}`,
      );
      return `${head}: ${parts || "no price"}`;
    });
    if (sel.errors.length) srcLines.push(...sel.errors.map((e) => `⚠️ ${e}`));
    fields.push({ name: "Sources", value: clip(srcLines.join("\n") || "No source has this item.") });
    const cc = sel.crossCheck;
    fields.push({
      name: "Cross-check",
      value:
        cc.lineages >= 2
          ? `${cc.agrees ? "✅" : "⚠️"} ${cc.lineages} sources ${cc.agrees ? "agree" : "disagree"}: typical ~${g(cc.consensus!)}, ${((cc.spread ?? 0) * 100).toFixed(0)}% apart. ${sel.reason}`.trim()
          : `${sel.reason} ${cc.notes.join(" ")}`.trim(),
    });
    const chosen = sel.chosen?.observation;
    if (chosen && !chosen.book && ctx.snapshot && chosen.observedAt > ctx.snapshot.observedAt && chosen.minUnitPrice !== null) {
      warnings.push(`ℹ️ A fresher lowest price (${g(chosen.minUnitPrice)}) is under Sources; the total walks the last stored listings.`);
    }
    const credit = creditsField(sel.observations.map((o) => o.attribution));
    if (credit) fields.push(credit);
    // A live source's own sales figure (shown, never stored) as a cross-check on ours.
    const other = sel.observations.find((o) => o.soldPerDay !== null && o.soldPerDay !== undefined && !o.book);
    if (salesInfo && other) {
      const note = salesInfo.value.lastIndexOf("\n_Estimate");
      const check = `${policyFor(other.provider as ProviderId).label} says ${perDay(other.soldPerDay!)}/day`;
      salesInfo.value = note >= 0 ? `${salesInfo.value.slice(0, note)}\n${check}${salesInfo.value.slice(note)}` : `${salesInfo.value}\n${check}`;
    }
  }
  const chart = trend && inv.view === "full" ? await trendPng(trend, { signals, timeZone: u.preferences.timezone, credit: ctx.snapshot?.provider === "blizzard" ? "Data: Blizzard" : `Data: ${ctx.sourceLabel}` }) : null;
  if (inv.view !== "full") {
    const lowest = listings ? quote.lowestUnitPrice : (consensus ?? null);
    const analysis = listings && quote.availableQuantity > 0 ? analyzeDepth(book, view.typicalPrice ?? consensus, await u.market.previousBook(ctx, item.id)) : null;
    const timingInfo = trend && trend.samples >= 2 ? priceTiming(trend.points, u.preferences.timezone) : null;
    const liq = sales && listings ? liquidity(sales.perDay, quote.availableQuantity, qty) : null;
    const cross = fields.find((f) => f.name === "Cross-check")?.value ?? null;
    const pageData = {
        item,
        qty,
        lowest,
        quote,
        book,
        history,
        trend,
        signals,
        analysis,
        liq,
        sales,
        typical: trend?.median ?? view.typicalPrice ?? consensus,
        footer: marketFooter(ctx, u.preferences.timezone),
        credits: fields.find((f) => f.name === "Data credits")?.value ?? null,
        marketKey: ctx.market.key,
      };
    // Old messages may still have the tab buttons.
    if (inv.view) return stockPage(env, u, inv.view, pageData);
    const card = await priceCard(env, u, pageData, {
      read: marketReadOf({ trend, signals, analysis, timing: timingInfo, liq }),
      crossCheck: cross,
      item,
      qty,
      lowest,
      total: listings && quote.filled > 0 ? quote.totalCost : null,
      trend: trend && trend.samples >= 2 ? trend : null,
      soldPerDay: sales?.perDay ?? null,
      listed: listings ? quote.availableQuantity : null,
      warnings,
      footer: marketFooter(ctx, u.preferences.timezone),
      credits: fields.find((f) => f.name === "Data credits")?.value ?? null,
      buyAt: quote.averageUnitPrice ?? quote.lowestUnitPrice ?? undefined,
      share: !!inv.share,
      query,
      guessed,
      others: others.map((o) => o.item),
    });
    return inv.share ? card : withCategory(card, item);
  }
  if (listings && quote.availableQuantity > 0) {
    const analysis = analyzeDepth(book, view.typicalPrice ?? consensus, await u.market.previousBook(ctx, item.id));
    fields.splice(depthAt, 0, ...depthFields(analysis));
  }
  return withIcon(env, {
    ephemeral: true,
    embeds: [
      {
        title: `💰 ${qty} × ${item.name}`,
        description: [...(guessed ? [`_Closest match for "${clip(query, 60)}"${others.length ? "; others below" : ""}._`] : []), ...lines, ...warnings].join("\n"),
        color: ctx.freshness.actionable ? COLORS.info : COLORS.warn,
        fields,
        footer: `Item ${item.id} · ${marketFooter(ctx, u.preferences.timezone)}`,
        ...(chart ? { image: PRICE_CHART } : {}),
      },
    ],
    ...(chart ? { files: [{ name: PRICE_CHART, data: chart }] } : {}),
    controls: [
      // Other close matches, one tap away (no menu to open).
      ...(others.length ? [others.slice(0, 4).map((o): Control => ({ kind: "button", id: cid("pr", o.item.id, qty), label: clip(o.item.name, 80), emoji: "↪️", style: "secondary" }))] : []),
      [
        { kind: "button", id: cid("v", "p", item.id, qty), label: "Refresh", emoji: "🔄", style: "secondary" },
        { kind: "button", id: cid("pq", item.id, qty), label: "Quantity", emoji: "🔢", style: "secondary" },
        { kind: "button", id: cid("b", item.id, qty, quote.averageUnitPrice ?? quote.lowestUnitPrice ?? undefined), label: "I bought it", emoji: "🛒", style: "success" },
        { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "secondary" },
        { kind: "button", id: cid("sh", "p", item.id, qty), label: "Share", emoji: "📣", style: "secondary" },
      ],
      // Own row: Discord allows 5 buttons per row and the first row is full once Share is added.
      [
        { kind: "button", id: cid("tm", item.id, qty), label: "Best times to buy and list", emoji: "⏰", style: "secondary" },
        { kind: "button", id: cid("pr", item.id, qty), label: "Picture", emoji: "🖼️", style: "secondary" },
      ],
    ],
  }, item.id);
}

const PRICE_CARD = "price.png";
const DEALS_CARD = "deals.png";
const PORTFOLIO_CARD = "portfolio.png";

/** Icons drawn inside cards wait this long in total; slower ones show a letter and are ready next time. */
const CARD_ICON_WAIT_MS = 900;

const CARD_VERDICT: Record<PriceTrend["verdict"], PriceCardData["verdict"]> = {
  "very-cheap": { label: "Very cheap now", tone: "good" },
  cheap: { label: "Cheap now", tone: "good" },
  normal: { label: "Normal price", tone: "neutral" },
  pricey: { label: "Pricey now", tone: "bad" },
  "very-pricey": { label: "Very pricey now", tone: "bad" },
  unknown: { label: "No verdict yet", tone: "watch" },
};
const TONE_DOT = { good: "🟢", watch: "🟡", bad: "🔴", neutral: "🔵" } as const;

/** Hourly prices squeezed into at most `buckets` medians, so the card's line is smooth. */
export function trendSeries(points: readonly { minUnitPrice: number }[], buckets = 60): number[] {
  if (points.length <= buckets) return points.map((p) => p.minUnitPrice);
  const out: number[] = [];
  for (let b = 0; b < buckets; b++) {
    const slice = points.slice(Math.floor((b * points.length) / buckets), Math.floor(((b + 1) * points.length) / buckets)).map((p) => p.minUnitPrice).sort((x, y) => x - y);
    if (slice.length) out.push(slice[slice.length >> 1]!);
  }
  return out;
}

/** The card reply's image: the PNG if it rendered, else nothing (the text line still says the essentials). */
async function cardImage(name: string, svg: string): Promise<Pick<Embed, "image"> & { files?: Reply["files"] }> {
  const png = await renderCardPng(svg);
  return png ? { image: name, files: [{ name, data: png }] } : {};
}

const CARD_SIGNAL: Record<PriceSignals["signal"], { label: string; tone: PriceCardData["verdict"]["tone"] } | null> = {
  "buy-dip": { label: "Buy signal", tone: "good" },
  falling: { label: "Dip, but still falling", tone: "watch" },
  "sell-high": { label: "Sell signal", tone: "bad" },
  "in-range": { label: "No signal: inside its usual range", tone: "neutral" },
  unknown: null,
};
const CARD_SWING = { steady: ["Steady", "good"], moderate: ["Some", "neutral"], swingy: ["Swingy", "watch"], wild: ["Wild", "bad"] } as const;
const CARD_SPREAD = { wide: ["Wide", "good"], "some room": ["Some room", "watch"], tight: ["Tight", "bad"], "above typical": ["Above typical", "neutral"] } as const;
const CARD_COMPETITION = { low: ["Quiet", "good"], medium: ["Busy", "watch"], high: ["Crowded", "bad"] } as const;
const BOOK_ROWS = 5;

/** The market read for the /price card: why, signal, swing, spread, competition, order book, best times. */
function marketReadOf(x: {
  trend: PriceTrend | null;
  signals: PriceSignals | null;
  analysis: ReturnType<typeof analyzeDepth> | null;
  timing: PriceTiming | null;
  liq: ReturnType<typeof liquidity> | null;
}): PriceRead {
  const sig = x.signals && x.signals.current !== null ? CARD_SIGNAL[x.signals.signal] : null;
  const vol = x.signals?.volatility;
  const levels = x.analysis?.depth.levels ?? [];
  const shown = levels.slice(0, BOOK_ROWS);
  const s = x.analysis?.spread;
  const c = x.analysis?.competition;
  const times = x.timing ? timingHint(x.timing).replace(/^⏰ /, "") : "";
  return {
    reason: x.trend && x.trend.current !== null && x.trend.reason ? x.trend.reason : null,
    signal: sig && x.signals ? { ...sig, reason: x.signals.reason } : null,
    floor: x.signals?.levels.support ?? null,
    ceiling: x.signals?.levels.resistance ?? null,
    swing: vol && vol.level !== "unknown" && vol.dailySwingBps !== null ? { label: CARD_SWING[vol.level][0], tone: CARD_SWING[vol.level][1], pct: Math.max(1, Math.round(vol.dailySwingBps / 100)) } : null,
    spread: s ? { label: `${CARD_SPREAD[s.label][0]}${s.gap > 0 ? ` ${Math.round(s.gapBps / 100)}%` : ""}`, tone: CARD_SPREAD[s.label][1], gapBps: s.gapBps } : null,
    competition: c && c.listings ? { label: CARD_COMPETITION[c.level][0], tone: CARD_COMPETITION[c.level][1], near: c.nearFloorListings } : null,
    sellsIn: shortSellIn(x.liq),
    book: shown.map((l) => ({ price: l.unitPrice, quantity: l.quantity, wall: l.wall })),
    bookMore: levels.slice(BOOK_ROWS).reduce((n, l) => n + l.quantity, 0),
    within5: x.analysis?.depth.bands[0]?.units ?? null,
    bestTimes: times ? times.charAt(0).toUpperCase() + times.slice(1) : null,
  };
}

/** "~5h", "~2d", "slow": how long the player's units take to sell, for a chip. */
function shortSellIn(liq: ReturnType<typeof liquidity> | null | undefined): string | null {
  if (!liq) return null;
  if (liq.frontDays === null) return "slow";
  return sellIn(liq.frontDays).replace(/ hours?$/, "h").replace(" days", "d").replace(" weeks", "wk");
}

/** One drill-down page of an item (📈 chart, 📊 signals, 📚 depth, 🧮 plan), with the tab row to move between them. */
/** One detail page of an item as a picture, with the line that explains it. */
async function tabSvg(
  env: CommandEnv,
  u: UserCtx,
  tab: StockTab,
  d: {
    item: ItemRow;
    qty: number;
    lowest: number | null;
    quote: Awaited<ReturnType<MarketService["quote"]>>["quote"];
    book: Awaited<ReturnType<MarketService["quote"]>>["book"];
    history: Awaited<ReturnType<MarketService["trendHistory"]>>;
    trend: PriceTrend | null;
    signals: PriceSignals | null;
    analysis: ReturnType<typeof analyzeDepth> | null;
    liq: ReturnType<typeof liquidity> | null;
    sales: SalesSummary | null;
    typical: number | null;
    footer: string;
    credits: string | null;
    marketKey: string;
  },
  icon: string | null,
): Promise<{ svg: string | null; line: string }> {
  const head = { name: d.qty > 1 ? `${d.qty} × ${d.item.name}` : d.item.name, icon, tab: TAB_TITLE[tab], price: d.lowest, footer: d.footer };
  const ind = indicators(d.history);
  const read = marketReadOf({ trend: d.trend, signals: d.signals, analysis: d.analysis, timing: null, liq: d.liq });
  let svg: string | null = null;
  let line = "";
  if (tab === "chart") {
    if (ind) {
      svg = chartPageSvg({ ...head, ind, floor: read.floor, ceiling: read.ceiling, soldDaily: d.sales?.daily ?? [], timeZone: u.preferences.timezone });
      line = "📈 Candles: green closed higher, red lower · gold and purple lines are averages · blue band is the normal range";
    } else line = "📈 The chart starts after two hourly prices are stored.";
  } else if (tab === "signals") {
    if (ind) {
      const meter = buyMeter({ trend: d.trend, ind, signals: d.signals, analysis: d.analysis, liq: d.liq });
      svg = signalsPageSvg({ ...head, ind, meter, swing: read.swing, signal: read.signal });
      line = "📊 A guide from price history, not a promise. RSI under 30 often bounces, over 70 often cools.";
    } else line = "📊 Signals start after two hourly prices are stored.";
  } else if (tab === "depth") {
    const a = d.analysis;
    svg = depthPageSvg({
      ...head,
      levels: (a?.depth.levels ?? []).map((l) => ({ price: l.unitPrice, quantity: l.quantity, wall: l.wall })),
      typical: d.typical,
      yourLast: d.quote.marginalUnitPrice ?? null,
      quantity: d.qty,
      spread: a?.spread && read.spread ? { ...read.spread, next: a.spread.nextPrice } : null,
      competition: a && read.competition ? { ...read.competition, undercuts: a.competition.undercuts, ladder: a.competition.undercutLadder } : null,
      within5: read.within5,
      totalUnits: a?.depth.totalUnits ?? 0,
    });
    line = "📚 Every unit listed, cheapest on the left. A steep climb means lots for sale at that price; gold marks a wall.";
  } else {
    const p = tradePlan({ book: d.book, quote: d.quote, typical: d.typical, qty: d.qty, settings: u.settings, marketKey: d.marketKey });
    const pos = (await env.ledger.positions(u.userId)).find((x) => x.itemId === d.item.id);
    const netUnit = d.typical !== null ? d.typical - ahCut(d.typical, u.settings.ahCutBps) : null;
    svg = planPageSvg({
      ...head,
      quantity: d.quote.filled || d.qty,
      cost: d.quote.filled ? d.quote.totalCost : null,
      listAt: p.listAt,
      cutBps: u.settings.ahCutBps,
      allowance: p.allowance,
      maxBuy: p.maxBuy,
      targetRoiBps: u.settings.targetRoiBps,
      sellsIn: shortSellIn(d.liq),
      holding: pos && pos.quantity > 0 ? { quantity: pos.quantity, averageCost: Math.floor(pos.totalCostCopper / pos.quantity), worth: netUnit !== null ? netUnit * pos.quantity : null } : null,
    });
    line = p.listAt !== null ? `🧮 Buy at or under **${g(p.maxBuy ?? 0)}** each, list at **${g(p.listAt)}**. Uses your /settings return target and AH cut.` : "🧮 Nothing listed to plan with.";
  }
  return { svg, line };
}

async function stockPage(
  env: CommandEnv,
  u: UserCtx,
  tab: StockTab,
  d: {
    item: ItemRow;
    qty: number;
    lowest: number | null;
    quote: Awaited<ReturnType<MarketService["quote"]>>["quote"];
    book: Awaited<ReturnType<MarketService["quote"]>>["book"];
    history: Awaited<ReturnType<MarketService["trendHistory"]>>;
    trend: PriceTrend | null;
    signals: PriceSignals | null;
    analysis: ReturnType<typeof analyzeDepth> | null;
    liq: ReturnType<typeof liquidity> | null;
    sales: SalesSummary | null;
    typical: number | null;
    footer: string;
    credits: string | null;
    marketKey: string;
  },
): Promise<Reply> {
  const icons = await iconImages(env.icons, [d.item.id], CARD_ICON_WAIT_MS, env.fetchIcon);
  const { svg, line } = await tabSvg(env, u, tab, d, icons.get(d.item.id) ?? null);
  const head = { name: d.qty > 1 ? `${d.qty} × ${d.item.name}` : d.item.name };
  const { files, ...image } = svg ? await cardImage(`${tab}.png`, svg) : {};
  return {
    ephemeral: true,
    embeds: [
      {
        title: image.image ? "" : `${TAB_TITLE[tab]}: ${head.name}`,
        description: [line, d.credits && `-# ${d.credits}`].filter(Boolean).join("\n"),
        color: COLORS.info,
        ...image,
        ...(image.image ? {} : { footer: d.footer }),
      },
    ],
    ...(files ? { files } : {}),
    controls: [
      tabRow(d.item.id, d.qty, tab),
      [
        { kind: "button", id: cid("b", d.item.id, d.qty, d.quote.averageUnitPrice ?? d.quote.lowestUnitPrice ?? undefined), label: "Bought", emoji: "🛒", style: "success" },
        { kind: "button", id: cid("pq", d.item.id, d.qty), label: "Quantity", emoji: "🔢", style: "secondary" },
        { kind: "button", id: cid("tm", d.item.id, d.qty), label: "Best times", emoji: "⏰", style: "secondary" },
        { kind: "button", id: cid("v", "p", d.item.id, d.qty), label: "Details", emoji: "📋", style: "secondary" },
      ],
    ],
  };
}

/** /price as a picture: icon, verdict, big price, trend line and four numbers. One line of text, icon buttons. */
async function priceCard(
  env: CommandEnv,
  u: UserCtx,
  pageData: Parameters<typeof stockPage>[3],
  d: {
    item: ItemRow;
    qty: number;
    lowest: number | null;
    total: number | null;
    trend: PriceTrend | null;
    soldPerDay: number | null;
    listed: number | null;
    warnings: string[];
    footer: string;
    credits: string | null;
    buyAt: number | undefined;
    share: boolean;
    read: PriceRead;
    crossCheck: string | null;
    /** Set when the search text was a guess: the text typed and the other close matches. */
    query: string;
    guessed: boolean;
    others: ItemRow[];
  },
): Promise<Reply> {
  const icons = await iconImages(env.icons, [d.item.id], CARD_ICON_WAIT_MS, env.fetchIcon);
  const verdict = d.trend && d.trend.current !== null ? CARD_VERDICT[d.trend.verdict] : CARD_VERDICT.unknown;
  const svg = priceCardSvg({
    name: d.item.name,
    quantity: d.qty,
    icon: icons.get(d.item.id) ?? null,
    verdict,
    lowest: d.lowest,
    total: d.total,
    normal: d.trend?.median ?? null,
    trend: d.trend ? trendSeries(d.trend.points) : [],
    trendSpan: d.trend ? trendSpan(d.trend) : null,
    change7dBps: d.trend?.change7dBps ?? null,
    soldPerDay: d.soldPerDay,
    listed: d.listed,
    footer: d.footer,
    read: d.read,
  });
  // Everything on one picture: the summary, then the chart, signals, plan and order book.
  // Shared copies keep only the summary (the plan shows your own position).
  const board = d.share ? svg : await priceBoard(env, u, pageData, svg, d.read, icons.get(d.item.id) ?? null);
  const { files, ...image } = await cardImage(PRICE_CARD, board);
  // The card has it all; the line keeps the exact prices (the card rounds) for typing into the game.
  const what = `${TONE_DOT[verdict.tone]} ${d.qty > 1 ? `${d.qty} × ` : ""}${d.item.name}`;
  const line = d.lowest === null ? `${what}: ${verdict.label.toLowerCase()}` : d.qty > 1 && d.total !== null ? `${what}: from **${g(d.lowest)}**, **${g(d.total)}** total` : `${what}: **${g(d.lowest)}** each`;
  // The market read in words, one short line each: why, the signal, how fast it sells, when to trade.
  const r = d.read;
  const readLines = [
    r.reason && `📌 ${r.reason}`,
    r.signal && `${TONE_DOT[r.signal.tone]} **${r.signal.label}**${r.signal.reason ? `: ${r.signal.reason}` : ""}`,
    r.sellsIn && `⏳ Yours sell in ${r.sellsIn}`,
    r.bestTimes && `⏰ Usually ${r.bestTimes}`,
  ].filter(Boolean) as string[];
  const id = d.item.id;
  return {
    ephemeral: true,
    embeds: [
      {
        // No title: the card shows the name. Without the image the title comes back.
        title: image.image ? "" : d.qty > 1 ? `${d.qty} × ${d.item.name}` : d.item.name,
        description: [d.guessed && `_Closest match for "${clip(d.query, 60)}"${d.others.length ? "; others below" : ""}._`, line, ...readLines, ...d.warnings, image.image && !d.share && "-# Tap the picture to open it full size.", d.crossCheck && `-# ${clip(d.crossCheck, 300)}`, d.credits && `-# ${d.credits}`].filter(Boolean).join("\n"),
        color: COLORS[verdict.tone === "good" ? "ok" : verdict.tone === "bad" ? "error" : verdict.tone === "watch" ? "warn" : "info"],
        ...image,
        // Without the image the footer carries the market and data age.
        ...(image.image ? {} : { footer: `Item ${id} · ${d.footer}` }),
      },
    ],
    ...(files ? { files } : {}),
    controls: d.share
      ? undefined
      : [
          // Other close matches, one tap away (no menu to open).
          ...(d.others.length ? [d.others.slice(0, 4).map((o): Control => ({ kind: "button", id: cid("pr", o.id, d.qty), label: clip(o.name, 80), emoji: "↪️", style: "secondary" }))] : []),
          [
            { kind: "button", id: cid("pr", id, d.qty), label: "Refresh", emoji: "🔄", style: "secondary" },
            { kind: "button", id: cid("b", id, d.qty, d.buyAt), label: "Bought", emoji: "🛒", style: "success" },
            { kind: "button", id: cid("pq", id, d.qty), label: "Quantity", emoji: "🔢", style: "secondary" },
            { kind: "button", id: cid("tm", id, d.qty), label: "Best times", emoji: "⏰", style: "secondary" },
            { kind: "button", id: cid("v", "p", id, d.qty), label: "Details", emoji: "📋", style: "secondary" },
          ],
          [
            { kind: "button", id: cid("sh", "p", id, d.qty), label: "Share", emoji: "📣", style: "secondary" },
            ...(env.quests ? [{ kind: "button", id: cid("is", id), label: "Where from", emoji: "📍", style: "secondary" } satisfies Control] : []),
          ],
        ],
  };
}

/** The /price board: summary card, then chart, buy or sell, trade plan and order book, in one column. */
async function priceBoard(env: CommandEnv, u: UserCtx, pd: Parameters<typeof stockPage>[3], summary: string, read: PriceRead, icon: string | null): Promise<string> {
  // One footer for the board (on the summary); the pages drop theirs.
  const page = async (tab: StockTab) => (await tabSvg(env, u, tab, { ...pd, footer: "" }, icon)).svg;
  const [chart, signals, plan] = await Promise.all([page("chart"), page("signals"), page("plan")]);
  const a = pd.analysis;
  const book = bookPanelSvg({
    levels: (a?.depth.levels ?? []).map((l) => ({ price: l.unitPrice, quantity: l.quantity, wall: l.wall })),
    more: Math.max(0, (a?.depth.totalUnits ?? 0) - (a?.depth.levels ?? []).slice(0, 10).reduce((n, l) => n + l.quantity, 0)),
    within5: read.within5,
    yourLast: pd.quote.filled ? (pd.quote.marginalUnitPrice ?? null) : null,
    quantity: pd.qty,
    sellsIn: read.sellsIn,
    bestTimes: read.bestTimes,
    spread: read.spread,
    competition: a && read.competition ? { ...read.competition, undercuts: a.competition.undercuts } : null,
    totalUnits: a?.depth.totalUnits ?? 0,
    typical: pd.typical,
  });
  const sections: DashboardSection[] = [{ title: "Price now", svg: summary }];
  if (chart) sections.push({ title: "Price chart", svg: chart, cropTop: PAGE_HEADER_H });
  if (signals) sections.push({ title: "Buy or sell?", svg: signals, cropTop: PAGE_HEADER_H });
  if (plan) sections.push({ title: "Trade plan", svg: plan, cropTop: PAGE_HEADER_H });
  sections.push({ title: "Order book", svg: book });
  // One tall column, read top to bottom.
  return dashboardSvg(sections, 1);
}

const TIMING_CHART = "best-times.png";

const pctOf = (bps: number) => `${Math.max(1, Math.abs(Math.round(bps / 100)))}%`;

/** One line for /price: "⏰ Usually cheapest 4–7 AM, priciest 7–10 PM". Empty without a pattern. */
function timingHint(t: PriceTiming): string {
  const parts: string[] = [];
  if (t.hourly?.buy && t.hourly.sell) parts.push(`cheapest ${hourRange(t.hourly.buy.start, t.hourly.buy.length)}, priciest ${hourRange(t.hourly.sell.start, t.hourly.sell.length)}`);
  if (t.weekly?.buy && t.weekly.sell) parts.push(`cheapest on ${weekdayName(t.weekly.buy.start, true)}, priciest on ${weekdayName(t.weekly.sell.start, true)}`);
  return parts.length ? `⏰ Usually ${parts.join(" · ")}` : "";
}

const STRENGTH: Record<"weak" | "clear", string> = {
  clear: "✅ Steady pattern",
  weak: "〰️ Weak pattern: a hint, not a rule",
};

/** /timing: when an item is usually cheapest (buy) and priciest (list), in the user's time zone. */
async function timing(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const query = reqStr(inv, "item");
  const qty = int(inv, "quantity") ?? 1;
  const item = await itemOrExplain(env, query);
  const ctx = await u.market.context(env.now());
  const tz = u.preferences.timezone;
  const t = priceTiming(await u.market.trendHistory(ctx, item.id, TREND_DAYS), tz);
  const lines: string[] = [];
  const fields: EmbedField[] = [];

  if (t.hourly?.buy && t.hourly.sell) {
    lines.push(
      `🛒 **Buy around ${hourRange(t.hourly.buy.start, t.hourly.buy.length)}**: usually ${pctOf(t.hourly.buy.vsNormalBps)} under normal`,
      `💰 **List around ${hourRange(t.hourly.sell.start, t.hourly.sell.length)}**: usually ${pctOf(t.hourly.sell.vsNormalBps)} over normal`,
      `${STRENGTH[t.hourly.strength as "weak" | "clear"]} by hour, from ${t.days} days of prices.`,
    );
  } else if (t.hourly) {
    lines.push(`➖ **No real best hour.** The price is about the same all day (it moves about ${pctOf(t.hourly.swingBps)} at most). Buy when /price says cheap.`);
  }
  if (t.weekly?.buy && t.weekly.sell) {
    lines.push(
      `📅 **Cheapest on ${weekdayName(t.weekly.buy.start)}s** (${pctOf(t.weekly.buy.vsNormalBps)} under) · **priciest on ${weekdayName(t.weekly.sell.start)}s** (${pctOf(t.weekly.sell.vsNormalBps)} over)${t.weekly.strength === "weak" ? " · weak pattern" : ""}`,
    );
  } else if (t.weekly) {
    lines.push("📅 No real best day: weekdays look about the same.");
  }
  if (t.quietHours) lines.push(`🤫 Fewest listings around ${hourRange(t.quietHours.start, t.quietHours.length)}: less undercutting if you list then.`);
  if (t.needs) lines.push(`⏳ Still learning: ${t.needs}.${t.hours ? "" : " A price is stored every hour while the bot runs."}`);

  if (t.hours) {
    const hourVals = t.hours.map((h) => h.vsNormalBps);
    fields.push({ name: "By hour, from 12 AM", value: `\`${sparkline(hourVals.map((v) => (v === null ? null : v)))}\`` });
  }
  if (t.weekdays) {
    fields.push({
      name: "By day",
      value: t.weekdays.map((d) => `${weekdayName(d.key, true)} ${d.vsNormalBps === null ? "?" : `${d.vsNormalBps > 0 ? "+" : d.vsNormalBps < 0 ? "−" : ""}${Math.abs(Math.round(d.vsNormalBps / 100))}%`}`).join(" · "),
    });
  }

  const chart = await timingPng(t, { credit: ctx.snapshot?.provider === "blizzard" ? "Data: Blizzard" : `Data: ${ctx.sourceLabel}` });
  return withIcon(env, {
    ephemeral: true,
    embeds: [
      {
        title: `⏰ Best times: ${item.name}`,
        description: lines.join("\n") || "No price history yet.",
        color: t.hourly?.strength === "clear" || t.weekly?.strength === "clear" ? COLORS.ok : COLORS.info,
        fields,
        footer: `Times in ${tz} · item ${item.id} · ${marketFooter(ctx, tz)}`,
        ...(chart ? { image: TIMING_CHART } : {}),
      },
    ],
    ...(chart ? { files: [{ name: TIMING_CHART, data: chart }] } : {}),
    controls: [
      [
        { kind: "button", id: cid("pr", item.id, qty), label: "Price now", emoji: "💰", style: "primary" },
        { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "secondary" },
        ...(t.hourly || t.weekly || t.hours || t.weekdays ? [shareButton("timing", item.id)] : []),
      ],
    ],
  }, item.id);
}

const ECONOMY_CHART = "economy.png";

/** "▲ 1.2%", "▼ 0.4%", "flat". */
function move(bpsVal: number | null): string {
  if (bpsVal === null) return "?";
  if (Math.abs(bpsVal) < 5) return "➖ flat";
  const p = Math.abs(bpsVal / 100);
  return `${bpsVal > 0 ? "▲" : "▼"} ${p.toFixed(p < 10 ? 1 : 0)}%`;
}

function dayKeyLabel(key: string): string {
  return new Date(`${key}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
}

/** The inflation and buying-power lines of /economy, in plain words. */
export function economyHeadline(r: EconomyReport): string[] {
  const lines: string[] = [];
  if (r.index === null || !r.baseDay) return lines;
  const parts = [r.change1dBps !== null ? `${move(r.change1dBps)} today` : null, r.change7dBps !== null && r.weekDays > 1 ? `${move(r.change7dBps)} ${r.weekDays >= 7 ? "this week" : `in ${r.weekDays} days`}` : null].filter(Boolean);
  if (parts.length) lines.push(`**${parts.join(" · ")}**`);
  if (r.buyingPowerBps !== null) {
    const loss = 10_000 - r.buyingPowerBps;
    const since = dayKeyLabel(r.baseDay);
    if (Math.abs(loss) < 10) lines.push(`🪙 A gold coin buys the same as on ${since}.`);
    else {
      const cost = Math.round(r.index);
      lines.push(
        `🪙 Gold buys **${Math.abs(loss / 100).toFixed(1)}% ${loss > 0 ? "less" : "more"}** than on ${since}${cost !== 100 ? `: what cost 100g then costs about **${cost}g** now` : ""}.`,
      );
    }
  }
  if (r.monthlyPaceBps !== null) {
    const pace = r.monthlyPaceBps;
    if (Math.abs(pace) < 100) lines.push("⚖️ Prices are steady: no real inflation lately.");
    else if (pace > 0) lines.push(`🔥 **Inflation**: at this week's pace, prices rise about **${Math.round(pace / 100)}% a month**.`);
    else lines.push(`🧊 **Deflation**: at this week's pace, prices fall about **${Math.round(-pace / 100)}% a month**. Gold is gaining value.`);
  }
  if (r.health) {
    const h = HEALTH_LABELS[r.health.band];
    lines.push(`🩺 Economy health: **${r.health.score}/100 ${h.name}** ${h.emoji}`);
  }
  return lines;
}

/** /economy: the Forever Commodity Index (inflation, gold buying power), sectors, drivers and economy health. */
async function economy(env: CommandEnv, u: UserCtx): Promise<Reply> {
  const ctx = await u.market.context(env.now());
  const tz = u.preferences.timezone;
  const r = await u.market.economy(ctx, tz);
  const fields: EmbedField[] = [];
  if (r.health) {
    fields.push({ name: "🩺 Health check", value: r.health.parts.map((p) => `**${p.score}** ${p.label}: ${p.note}`).join("\n") });
  }
  if (r.sectors.length && r.change7dBps !== null) {
    fields.push({
      name: r.weekDays >= 7 ? "Sectors this week" : `Sectors, last ${r.weekDays} day${r.weekDays === 1 ? "" : "s"}`,
      value: r.sectors.map((s) => `${SECTOR_LABELS[s.sector].emoji} ${SECTOR_LABELS[s.sector].name} ${move(s.change7dBps)}`).join("\n"),
      inline: true,
    });
  }
  const drivers = r.drivers.filter((d) => Math.abs(d.contributionBps) >= 1).slice(0, 4);
  if (drivers.length) {
    fields.push({
      name: "Moving the index",
      value: drivers.map((d) => `${SECTOR_LABELS[d.sector].emoji} ${d.name} ${move(d.changeBps)}`).join("\n"),
      inline: true,
    });
  }
  const description = [...economyHeadline(r)];
  if (r.needs) description.push(`⏳ Still learning: ${r.needs}.${r.days.length ? "" : " Prices are stored every hour while the bot runs."}`);
  const credit = ctx.snapshot?.provider === "blizzard" ? "Data: Blizzard" : `Data: ${ctx.sourceLabel}`;
  const chart = await economyPng(r, { credit });
  const band = r.health?.band;
  return {
    ephemeral: true,
    embeds: [
      {
        title: r.index === null ? "📈 Forever Commodity Index" : `📈 Forever Commodity Index: ${r.index.toFixed(1)}`,
        description: description.join("\n") || "No price history yet.",
        color: band === "booming" || band === "healthy" ? COLORS.ok : band === "weak" || band === "stressed" ? COLORS.warn : COLORS.info,
        fields,
        footer: dots(
          `Basket ${r.coveredItems} of ${r.basketSize} raw materials`,
          r.weighting === "traded" ? "weighted by gold traded" : r.weighting === "listed" ? "weighted by gold listed" : "",
          r.baseDay ? `100 = ${dayKeyLabel(r.baseDay)}` : "",
          marketFooter(ctx, tz),
        ),
        ...(chart ? { image: ECONOMY_CHART } : {}),
      },
    ],
    ...(chart ? { files: [{ name: ECONOMY_CHART, data: chart }] } : {}),
    ...(r.index !== null ? { controls: [[shareButton("economy")]] } : {}),
  };
}

async function market(env: CommandEnv, u: UserCtx, share: boolean): Promise<Reply> {
  const ctx = await u.market.context(env.now());
  const lookup = await u.market.lookup(ctx);
  const movers = lookup.infos
    .map((i) => {
      const v = viewItemMarket(lookup.book(i.id), lookup.history(i.id));
      if (v.typicalPrice === null || v.currentLowest === null || v.history.samples < 3) return null;
      return { name: i.name, now: v.currentLowest, typical: v.typicalPrice, change: (v.currentLowest - v.typicalPrice) / v.typicalPrice };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
    .slice(0, 5);
  const missing = ctx.snapshot ? await findMissingHours(env.db, ctx.market.id, new Date(ctx.now.getTime() - 24 * 3600_000), ctx.now, u.market.ignoredProviders) : [];
  return {
    ephemeral: true,
    embeds: [
      {
        title: `📊 Market: ${ctx.market.label}`,
        description: [
          `${ctx.freshness.actionable ? "🟢" : "🟠"} ${ctx.freshness.explanation}`,
          dots(
            `${(ctx.snapshot?.listingCount ?? 0).toLocaleString("en-US")} listings`,
            missing.length ? `⚠️ ${missing.length} hour${missing.length === 1 ? "" : "s"} missing in the last day` : "no gaps in the last day",
          ),
        ].join("\n"),
        color: ctx.freshness.actionable ? COLORS.info : COLORS.warn,
        fields: [
          {
            name: "Biggest moves vs. typical price",
            value: movers.length
              ? movers.map((m) => `${m.change >= 0 ? "📈" : "📉"} **${m.change >= 0 ? "+" : ""}${(m.change * 100).toFixed(0)}%** ${m.name}: ${g(m.now)} (usually ${g(m.typical)})`).join("\n")
              : "Not enough history.",
          },
          // How the bot gets its data matters to the player running it, not to the channel.
          ...(share ? [] : [{ name: "Providers", value: await providerLines(env, ctx.now) }]),
        ],
        footer: `${ctx.market.namespace} house ${ctx.market.houseId} · ${marketFooter(ctx, u.preferences.timezone)}`,
      },
    ],
    ...(ctx.snapshot ? { controls: [[shareButton("market")]] } : {}),
  };
}

export async function engineInputs(env: CommandEnv, u: UserCtx, ctx: MarketContext) {
  const lookup = await u.market.lookup(ctx);
  const positions = await env.ledger.positions(u.userId);
  const held = new Map(positions.map((p) => [p.itemId, p.quantity]));
  const listed = await env.ledger.listings(u.userId, "active");
  const unlisted = new Map(positions.map((p) => [p.itemId, p.quantity - listed.filter((l) => l.itemId === p.itemId).reduce((n, l) => n + l.quantity, 0)]));
  const dealInputs: DealInput[] = lookup.infos.map((info) => ({
    item: info,
    book: lookup.book(info.id),
    history: lookup.history(info.id),
    heldQuantity: held.get(info.id) ?? 0,
    reference: lookup.reference?.(info.id) ?? null,
  }));
  const account = await env.ledger.account(u.userId);
  return { lookup, dealInputs, unlisted, cash: account.cashCopper };
}

async function deals(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const ctx = await u.market.context(env.now());
  const { dealInputs, cash, lookup } = await engineInputs(env, u, ctx);
  const caps = planCaps(cash, u.settings, money(inv, "budget"));
  const result = findDeals({ inputs: dealInputs, settings: u.settings, budget: Math.min(caps.budget, caps.positionCap || caps.budget), freshness: ctx.freshness, limit: DEALS_ON_CARD });
  const perDeal = Math.min(caps.budget, caps.positionCap || caps.budget);
  const total = result.deals.reduce((n, d) => n + d.expectedProfit, 0);
  const budgetArg = money(inv, "budget");
  if (inv.view !== "full") return dealsCard(env, { result, total, perDeal, budget: caps.budget, budgetArg, footer: marketFooter(ctx, u.preferences.timezone), credits: creditsField(referenceCredits(lookup.referenceSources))?.value ?? null, share: !!inv.share });
  const embed: Embed = {
    // A shared copy shows prices only: quantities, totals and gold profit are sized to the player's budget.
    title: result.deals.length ? `💰 ${result.deals.length} deal${result.deals.length === 1 ? "" : "s"}${inv.share ? "" : ` · ${signed(total)} est. profit`}` : "💰 Deals",
    description: result.actionable
      ? [
          // A shared copy leaves out how much gold the player has to spend.
          result.deals.length ? (inv.share ? "" : `Up to **${g(perDeal)}** each, from **${g(caps.budget)}** to spend (${g(caps.reserve)} kept in reserve).`) : result.explanation,
          result.deals.length ? "Profit is after the AH cut. Tips are best guesses from recent prices." : "",
        ].filter(Boolean).join("\n")
      : `⚠️ ${result.explanation}`,
    color: result.actionable ? (result.deals.length ? COLORS.ok : COLORS.info) : COLORS.warn,
    fields: result.deals.map((d, i) => ({
      name: `${i + 1}. ${d.itemName}`,
      value: clip(
        [
          inv.share ? `📈 **${roi(d.roiBps)}** return` : profitLine(d.expectedProfit, d.roiBps),
          dealTips(d),
          inv.share ? `🛒 Buy at ≤ **${g(d.maxUnitPrice)}** each` : `🛒 Buy **${d.buyQuantity}** at ≤ **${g(d.maxUnitPrice)}** each (${gs(d.totalCost)} total)`,
          d.kind === "vendor"
            ? `🏪 Sell to a vendor at ${g(d.targetUnitPrice)} each`
            : `🏷️ List at **${g(d.targetUnitPrice)}** each`,
        ].join("\n"),
      ),
    })),
    footer: marketFooter(ctx, u.preferences.timezone),
  };
  const credit = creditsField(referenceCredits(lookup.referenceSources));
  if (credit) embed.fields = [...(embed.fields ?? []), credit];
  const controls: Reply["controls"] = [];
  if (result.deals.length)
    controls.push([
      {
        kind: "select",
        id: cid("db"),
        placeholder: "🛒 Bought one? Record it…",
        options: result.deals.map((d, i) => ({
          label: clip(`${i + 1}. ${d.itemName}`, 100),
          value: `${d.itemId}:${d.buyQuantity}:${d.averageUnitCost}`,
          description: clip(`${d.buyQuantity} at ≤ ${g(d.maxUnitPrice)} · ${signed(d.expectedProfit)}`, 100),
        })),
      },
    ]);
  controls.push([
    { kind: "button", id: cid("v", "d", budgetArg), label: "Refresh", emoji: "🔄", style: "secondary" },
    { kind: "button", id: cid("dB"), label: "Change budget", emoji: "💰", style: "secondary" },
    { kind: "button", id: cid("m", "backtest"), label: "Track record", emoji: "🧪", style: "secondary" },
    { kind: "button", id: cid("dr", budgetArg), label: "Picture", emoji: "🖼️", style: "secondary" },
  ]);
  if (result.deals.length) controls[controls.length - 1]!.push({ kind: "button", id: cid("sh", "d", budgetArg), label: "Share", emoji: "📣", style: "secondary" });
  warmIcons(env, result.deals.slice(1).map((d) => d.itemId));
  return withIcon(env, withDashboard(env, { ephemeral: true, embeds: [embed], controls }), result.deals[0]?.itemId);
}

/** Spending limit for vendor flips: all investable gold (no resale risk), or none when the player tracks no gold. */
export function vendorBudget(cash: number, settings: UserCtx["settings"]): number | null {
  return cash > 0 ? planCaps(cash, settings).budget : null;
}

const VENDOR_FLIPS_LISTED = 12;

/** Only what is listed for less than a vendor pays, most total profit first. A shared copy shows prices and percent only, like /deals. */
async function vendorFlips(env: CommandEnv, u: UserCtx, share: boolean): Promise<Reply> {
  const ctx = await u.market.context(env.now());
  const { dealInputs, cash, lookup } = await engineInputs(env, u, ctx);
  const budget = vendorBudget(cash, u.settings);
  const r = findVendorFlips({ inputs: dealInputs, budget, freshness: ctx.freshness, limit: VENDOR_FLIPS_LISTED });
  const footer = marketFooter(ctx, u.preferences.timezone);
  const priced = dealInputs.some((d) => d.item.vendorSellPrice > 0);
  const explanation = r.actionable && !priced ? "Vendor prices haven't loaded yet. They download when the bot starts; try again in a minute." : r.explanation;
  const controls: NonNullable<Reply["controls"]> = [];
  if (r.deals.length) {
    controls.push([
      {
        kind: "select",
        id: cid("db"),
        placeholder: "🛒 Bought one? Record it…",
        options: r.deals.map((x, i) => ({
          label: clip(`${i + 1}. ${x.itemName}`, 100),
          value: `${x.itemId}:${x.buyQuantity}:${x.averageUnitCost}`,
          description: clip(`${x.buyQuantity} at ≤ ${g(x.maxUnitPrice)} · ${signed(x.expectedProfit)}`, 100),
        })),
      },
    ]);
    controls.push([{ kind: "select", id: cid("io"), placeholder: "📈 Open an item's listings…", options: r.deals.map((x, i) => ({ label: clip(`${i + 1}. ${x.itemName}`, 100), value: String(x.itemId) })) }]);
  }
  controls.push([
    { kind: "button", id: cid("vf"), label: "Refresh", emoji: "🔄", style: "secondary" },
    { kind: "button", id: cid("m", "alerts", "view"), label: "Alerts", emoji: "🔔", style: "secondary" },
    ...(r.deals.length ? [shareButton("vendor")] : []),
  ]);
  if (!r.deals.length) {
    if (share) throw new UserError("There are no vendor flips to share right now.");
    const ok = r.actionable && priced;
    const { files, ...image } = await cardImage(DEALS_CARD, messageCard("No vendor flips right now", explanation, ok ? "neutral" : "watch", footer, WIDE_W));
    return withDashboard(env, {
      ephemeral: true,
      embeds: [{ title: image.image ? "" : "🏪 Vendor flips", description: `${ok ? "🔵" : "🟡"} ${explanation}`, color: ok ? COLORS.info : COLORS.warn, ...image }],
      ...(files ? { files } : {}),
      controls,
    });
  }
  const shown = r.deals.slice(0, DEALS_ON_CARD);
  const cost = shown.reduce((n, x) => n + x.totalCost, 0);
  // Each item is sized on its own; a total only makes sense when the gold covers all of them.
  const total = budget === null || cost <= budget ? shown.reduce((n, x) => n + x.expectedProfit, 0) : null;
  const icons = await iconImages(env.icons, shown.map((x) => x.itemId), CARD_ICON_WAIT_MS, env.fetchIcon);
  const svg = dealsCardSvg({
    title: "Vendor flips",
    totalLabel: "profit",
    total: share ? null : total,
    perDeal: share ? null : budget,
    footer,
    rows: shown.map((x) => ({
      name: x.itemName,
      icon: icons.get(x.itemId) ?? null,
      tone: x.confidence === "high" ? "good" : "watch",
      speed: "instant",
      buyAt: x.maxUnitPrice,
      listAt: x.targetUnitPrice,
      vendor: true,
      profit: share ? null : x.expectedProfit,
      roiBps: x.roiBps,
      quantity: share ? null : x.buyQuantity,
      notes: dots(!share && `costs ${gs(x.totalCost)}`, !share && x.roiBps !== null && `${roi(x.roiBps)} return`, x.confidence !== "high" && "check vendor price"),
    })),
  });
  const { files, ...image } = await cardImage(DEALS_CARD, svg);
  const rest = r.deals.map((x, i) => ({ x, i })).slice(image.image ? DEALS_ON_CARD : 0);
  const credits = creditsField(referenceCredits(lookup.referenceSources))?.value;
  return withDashboard(env, {
    ephemeral: true,
    embeds: [
      {
        title: image.image ? "" : "🏪 Vendor flips",
        description: [
          "🏪 Buy on the auction house, sell to any vendor. Prices are up to an hour old, so check in game first.",
          r.deals.some((x) => x.confidence !== "high") && "🟡 The vendor price is from Classic: check the item's sell price before you buy.",
          ...rest.map(({ x, i }) => `${i + 1}. **${x.itemName}**: buy ${share ? "" : `${x.buyQuantity} `}at ≤ ${g(x.maxUnitPrice)}, vendor pays ${g(x.targetUnitPrice)}, ${share ? `+${roi(x.roiBps)}` : signed(x.expectedProfit)}${x.confidence !== "high" ? " 🟡" : ""}`),
          r.found > r.deals.length && `…and ${r.found - r.deals.length} smaller ones.`,
          credits && `-# ${credits}`,
        ].filter(Boolean).join("\n"),
        color: COLORS.ok,
        ...image,
        ...(image.image ? {} : { footer }),
      },
    ],
    ...(files ? { files } : {}),
    controls,
  });
}

/** Short speed word under a deal's profit on the card. */
function speedWord(d: { kind: "flip" | "vendor"; expectedDays: number }): string {
  if (d.kind === "vendor") return "instant";
  if (d.expectedDays < 1) return "sells fast";
  if (d.expectedDays <= 2.5) return "1-2 days";
  if (d.expectedDays <= 5) return "few days";
  return "slow";
}

/** /deals as a picture: one row per deal with its icon, buy and list prices, profit and a colored dot. */
async function dealsCard(
  env: CommandEnv,
  d: { result: ReturnType<typeof findDeals>; total: number; perDeal: number; budget: number; budgetArg: number | undefined; footer: string; credits: string | null; share: boolean },
): Promise<Reply> {
  const deals = d.result.deals;
  const controls: NonNullable<Reply["controls"]> = [];
  if (!d.share && deals.length)
    controls.push([
      {
        kind: "select",
        id: cid("db"),
        placeholder: "🛒 Bought one? Record it…",
        options: deals.map((x, i) => ({
          label: clip(`${i + 1}. ${x.itemName}`, 100),
          value: `${x.itemId}:${x.buyQuantity}:${x.averageUnitCost}`,
          description: clip(`${x.buyQuantity} at ≤ ${g(x.maxUnitPrice)} · ${signed(x.expectedProfit)}`, 100),
        })),
      },
    ]);
  if (!d.share && deals.length)
    controls.push([{ kind: "select", id: cid("io"), placeholder: "📈 Open an item's chart and signals…", options: deals.map((x, i) => ({ label: clip(`${i + 1}. ${x.itemName}`, 100), value: String(x.itemId) })) }]);
  if (!d.share)
    controls.push([
      { kind: "button", id: cid("dr", d.budgetArg), label: "Refresh", emoji: "🔄", style: "secondary" },
      { kind: "button", id: cid("dB"), label: "Budget", emoji: "💰", style: "secondary" },
      { kind: "button", id: cid("m", "backtest"), label: "Track record", emoji: "🧪", style: "secondary" },
      { kind: "button", id: cid("v", "d", d.budgetArg), label: "Details", emoji: "📋", style: "secondary" },
      ...(deals.length ? [{ kind: "button" as const, id: cid("sh", "d", d.budgetArg), label: "Share", emoji: "📣", style: "secondary" as const }] : []),
    ]);
  if (!deals.length) {
    const tone = d.result.actionable ? "neutral" : "watch";
    const { files, ...image } = await cardImage(DEALS_CARD, messageCard("No deals right now", d.result.explanation, tone, d.footer, WIDE_W));
    return withDashboard(env, {
      ephemeral: true,
      embeds: [{ title: image.image ? "" : "💰 Deals", description: `${d.result.actionable ? "🔵" : "🟡"} ${d.result.explanation}`, color: d.result.actionable ? COLORS.info : COLORS.warn, ...image }],
      ...(files ? { files } : {}),
      controls,
    });
  }
  const icons = await iconImages(env.icons, deals.map((x) => x.itemId), CARD_ICON_WAIT_MS, env.fetchIcon);
  const svg = dealsCardSvg({
    total: d.share ? null : d.total,
    perDeal: d.share ? null : d.perDeal,
    footer: d.footer,
    rows: deals.map((x) => ({
      name: x.itemName,
      icon: icons.get(x.itemId) ?? null,
      tone: x.confidence === "high" ? "good" : x.confidence === "medium" ? "watch" : "bad",
      speed: speedWord(x),
      buyAt: x.maxUnitPrice,
      listAt: x.targetUnitPrice,
      vendor: x.kind === "vendor",
      profit: d.share ? null : x.expectedProfit,
      roiBps: x.roiBps,
      quantity: d.share ? null : x.buyQuantity,
      notes: dots(
        x.kind === "vendor" ? (x.confidence === "high" ? "Sure thing" : "check vendor price") : trustTip(x.confidence).text,
        markupTip(x.roiBps)?.text,
        x.roiBps !== null && `${roi(x.roiBps)} return`,
        x.market?.competition === "high" && "crowded",
        x.market?.wall && `wall at ${gs(x.market.wall.unitPrice)}`,
      ),
    })),
  });
  const { files, ...image } = await cardImage(DEALS_CARD, svg);
  const line = d.result.actionable ? "🟢 buy now · 🟡 worth a look · 🔴 risky" : `⚠️ ${d.result.explanation}`;
  // Without the image, the deals still have to be readable: one short line each.
  // The card shows the best few; the rest get one short line each (and are in the menus above).
  const fallback = (image.image ? deals.slice(DEALS_ON_CARD).map((x, i) => ({ x, i: i + DEALS_ON_CARD })) : deals.map((x, i) => ({ x, i }))).map(({ x, i }) => `${i + 1}. **${x.itemName}**: buy ≤ ${g(x.maxUnitPrice)}, list ${g(x.targetUnitPrice)}${d.share ? "" : `, ${signed(x.expectedProfit)}`}`);
  return withDashboard(env, {
    ephemeral: true,
    embeds: [
      {
        title: image.image ? "" : d.share ? `💰 ${deals.length} deal${deals.length === 1 ? "" : "s"}` : `💰 ${deals.length} deal${deals.length === 1 ? "" : "s"} · ${signed(d.total)}`,
        description: [line, ...fallback, d.credits && `-# ${d.credits}`].filter(Boolean).join("\n"),
        color: d.result.actionable ? COLORS.ok : COLORS.warn,
        ...image,
        ...(image.image ? {} : { footer: d.footer }),
      },
    ],
    ...(files ? { files } : {}),
    controls,
  });
}

const BACKTEST_HOLD_DAYS = 3;
/** Fewer finished trades than this is too few to judge the bot by. */
const BACKTEST_MIN_TRADES = 5;
/** Per-deal budget when the player tracks no cash yet. */
const BACKTEST_DEFAULT_BUDGET = 100_00_00;
const backtestCache = new Map<string, { at: number; result: BacktestResult }>();

/** "5h", "1.5 days" */
function hoursText(h: number): string {
  return h < 36 ? `${Math.max(1, Math.round(h))}h` : `${(h / 24).toFixed(h < 240 ? 1 : 0)} days`;
}

function shortDay(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(d);
}

/** "+12%" / "-4%": profit as percent of what was spent. */
function signedRoi(profit: number, cost: number): string {
  if (cost <= 0) return "n/a";
  return `${profit > 0 ? "+" : ""}${roi(Math.round((profit * 10_000) / cost))}`;
}

/** One-line verdict on whether to trust /deals, from the replay. */
function backtestVerdict(r: BacktestResult, amount: (profit: number, cost: number) => string): string {
  const s = r.summary;
  const done = s.sold + s.unsold;
  if (done < BACKTEST_MIN_TRADES)
    return `⏳ **Too early to judge**: only ${done} finished deal${done === 1 ? "" : "s"} to check so far. More history makes this sharper.`;
  const rate = Math.round((s.hitRate ?? 0) * 100);
  const sold = `${rate}% of deals sold within ${r.holdDays} days and they made **${amount(s.profit, s.invested)}**`;
  if ((s.hitRate ?? 0) >= 0.7 && s.profit > 0) return `🟢 **Worth following**: ${sold}.`;
  if ((s.hitRate ?? 0) >= 0.5 && s.profit > 0) return `🟡 **Mixed**: ${sold}. Stick to the safer picks.`;
  return `🔴 **Be careful**: ${sold}.`;
}

async function backtest(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const ctx = await u.market.context(env.now());
  const days = Math.min(30, Math.max(2, int(inv, "days") ?? 30));
  const account = await env.ledger.account(u.userId);
  const caps = planCaps(account.cashCopper, u.settings, money(inv, "budget"));
  const asked = money(inv, "budget");
  const fromDeals = Math.min(caps.budget, caps.positionCap || caps.budget);
  const budget = asked ?? (fromDeals > 0 ? fromDeals : BACKTEST_DEFAULT_BUDGET);
  const key = [ctx.market.key, ctx.snapshot?.id ?? 0, days, budget, JSON.stringify(u.settings), u.market.historyDays].join("|");
  let result = backtestCache.get(key)?.result;
  if (!result) {
    const series = await u.market.backtestSeries(ctx, days);
    result = backtestDeals(series, { settings: u.settings, budget, historyDays: u.market.historyDays, holdDays: BACKTEST_HOLD_DAYS, everyHours: 24, limit: 5 });
    backtestCache.set(key, { at: Date.now(), result });
    // Keep only the newest few results (one per hourly snapshot and budget).
    while (backtestCache.size > 20) backtestCache.delete(backtestCache.keys().next().value!);
  }
  const r = result;
  const s = r.summary;
  // Trades are sized to the player's gold, so a shared copy gives every result in percent of what was spent.
  const amount = (profit: number, cost: number) => (inv.share ? signedRoi(profit, cost) : signed(profit));
  const tz = u.preferences.timezone;
  const fields: EmbedField[] = [];
  const done = s.sold + s.unsold;
  if (r.note) {
    // Nothing to replay yet.
  } else if (!s.trades) {
    fields.push({ name: "📊 Results", value: `/deals would have suggested nothing on any of the ${r.runs} days. It only suggests buys that clear your ${u.settings.targetRoiBps / 100}% target return.` });
  } else {
    fields.push({
      name: "📊 Results",
      value: [
        dots(`✅ **${s.sold}** sold`, `❌ **${s.unsold}** didn't`, s.open > 0 && `⏳ ${s.open} still open`),
        done && inv.share ? `💰 **${amount(s.profit, s.invested)}** return` : done ? `💰 **${signed(s.profit)}** on ${gs(s.invested)} spent (${roi(s.invested > 0 ? Math.floor((s.profit * 10_000) / s.invested) : null)})` : null,
        done ? `🎯 The bot expected ${amount(s.expectedProfit, s.invested)}` : null,
        s.medianHoursToSell !== null ? `⏱️ Typical sale after ${hoursText(s.medianHoursToSell)}${s.medianExpectedHours !== null ? ` (bot guessed ${hoursText(s.medianExpectedHours)})` : ""}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    });
    const groups = (["high", "medium", "low"] as const).filter((c) => r.byConfidence[c].sold + r.byConfidence[c].unsold > 0);
    if (groups.length > 1)
      fields.push({
        name: "🎚️ By confidence",
        value: groups
          .map((c) => {
            const gr = r.byConfidence[c];
            return dots(confidence(c), `${Math.round((gr.hitRate ?? 0) * 100)}% sold`, amount(gr.profit, gr.invested));
          })
          .join("\n"),
      });
    const finished = r.trades.filter((t) => t.outcome !== "open").sort((a, b) => b.profit! - a.profit!);
    const line = (t: BacktestTrade) =>
      dots(`${t.outcome === "sold" ? "✅" : "❌"} ${t.itemName}`, shortDay(t.at, tz), `**${amount(t.profit!, t.cost)}**`, t.outcome === "sold" ? `sold in ${hoursText(t.hoursToSell!)}` : "never hit the price");
    if (finished.length) fields.push({ name: "🏆 Best", value: clip(finished.slice(0, 3).map(line).join("\n")) });
    const worst = finished.slice(3).filter((t) => t.profit! < 0).slice(-3).reverse();
    if (worst.length) fields.push({ name: "💸 Worst", value: clip(worst.map(line).join("\n")) });
  }
  fields.push({
    name: "ℹ️ How this works",
    value: `Replays /deals once a day (top 5${inv.share ? "" : `, up to ${g(budget)} each`}) using only the prices known that day. A deal counts as sold if the lowest price later reached its listing price within ${BACKTEST_HOLD_DAYS} days; if not, it is sold off at the last price. Live sources can't be replayed, so this checks the stored Blizzard hourly prices.`,
  });
  const period = r.from && r.to ? `${shortDay(r.from, tz)} to ${shortDay(r.to, tz)} · ${r.runs} day${r.runs === 1 ? "" : "s"} replayed` : null;
  return {
    ephemeral: true,
    embeds: [
      {
        title: `🧪 /deals track record · last ${days} days`,
        description: [r.note ? `⏳ ${r.note}` : backtestVerdict(r, amount), period].filter(Boolean).join("\n"),
        color: r.note || done < BACKTEST_MIN_TRADES ? COLORS.info : (s.hitRate ?? 0) >= 0.7 && s.profit > 0 ? COLORS.ok : (s.hitRate ?? 0) >= 0.5 && s.profit > 0 ? COLORS.warn : COLORS.error,
        fields,
        footer: dots("Past results don't guarantee future ones", marketFooter(ctx, tz)),
      },
    ],
    controls: [
      [
        { kind: "button", id: cid("m", "deals"), label: "Deals now", emoji: "💰", style: "success" },
        ...(s.trades ? [shareButton("backtest", days, asked ?? 0)] : []),
        { kind: "button", id: cid("hm"), label: "Browse", emoji: "🗂️", style: "primary" },
      ],
    ],
  };
}

async function craftOpportunities(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const ctx = await u.market.context(env.now());
  const { lookup, unlisted } = await engineInputs(env, u, ctx);
  const recipes = await getRecipes(env.db);
  const result = findCraftOpportunities({
    recipes,
    character: { professions: u.character.professions, knownRecipeIds: u.character.knownRecipeIds },
    // A shared copy prices every material as bought, and says nothing about the player's stock.
    holdings: inv.share ? new Map() : unlisted,
    market: lookup,
    settings: u.settings,
    freshness: ctx.freshness,
    profession: str(inv, "profession"),
    crafts: int(inv, "crafts") ?? 1,
    limit: 5,
  });
  const reply: Reply = {
    ephemeral: true,
    embeds: [
      {
        title: "🔨 Craft opportunities",
        description: result.actionable ? inv.share ? result.explanation : `${result.explanation}\n✅ recipe you know · ❔ you can learn it (not confirmed)` : `⚠️ ${result.explanation}`,
        color: result.actionable ? COLORS.info : COLORS.warn,
        fields: result.opportunities.map((o, i) => ({
          name: `${i + 1}. ${o.crafts > 1 ? `${o.crafts}× ` : ""}${o.recipeName}`,
          value: clip(
            [
              dots(profitLine(o.expectedProfit ?? 0, o.roiBps), tip(trustTip(o.confidence))),
              `${inv.share ? "📘" : o.status === "known" ? "✅" : "❔"} ${o.profession} ${o.skillRequired} · makes ${o.outputQuantity}${o.outputName !== o.recipeName ? ` ${o.outputName}` : ""}`,
              `🧱 ${o.materials.map((m) => `${m.needed} ${m.itemName}${m.fromStock ? ` (${m.fromStock} owned)` : ""}${m.source === "vendor" ? " (vendor)" : ""}`).join(", ")}`,
              `🛒 Spend ${gs(o.cashOutlay)}${o.stockOpportunityCost ? ` + ${gs(o.stockOpportunityCost)} of your stock` : ""}`,
              `🏷️ List at **${o.targetUnitPrice !== null ? g(o.targetUnitPrice) : "?"}** · ${o.competition.units} competing`,
            ].join("\n"),
          ),
        })),
        footer: marketFooter(ctx, u.preferences.timezone),
      },
    ],
  };
  if (result.opportunities.length) reply.controls = [[shareButton("crafts", int(inv, "crafts") ?? 1, str(inv, "profession"))]];
  const credit = creditsField(referenceCredits(lookup.referenceSources));
  if (credit) reply.embeds[0]!.fields = [...(reply.embeds[0]!.fields ?? []), credit];
  return withIcon(env, reply, result.opportunities[0]?.outputItemId);
}

async function invest(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const ctx = await u.market.context(env.now());
  const { lookup, dealInputs, unlisted, cash } = await engineInputs(env, u, ctx);
  const caps = planCaps(cash, u.settings, money(inv, "budget"));
  const dealResult = findDeals({ inputs: dealInputs, settings: u.settings, budget: caps.budget, freshness: ctx.freshness, limit: 25 });
  const recipes = await getRecipes(env.db);
  const craftResult = findCraftOpportunities({
    recipes,
    character: { professions: u.character.professions, knownRecipeIds: u.character.knownRecipeIds },
    holdings: unlisted,
    market: lookup,
    settings: u.settings,
    freshness: ctx.freshness,
    limit: 25,
  });
  const plan = planInvestment({
    cash,
    settings: u.settings,
    freshness: ctx.freshness,
    deals: dealResult.deals,
    crafts: craftResult.opportunities,
    books: (id) => lookup.book(id),
    requestedBudget: money(inv, "budget"),
    horizonHours: int(inv, "horizon") ?? 48,
  });
  // Still the untouched starting bankroll: the plan is sized on a number the player never set.
  const defaultCash = cash === DEFAULT_STARTING_BANKROLL && u.preferences.startingBankrollCopper === DEFAULT_STARTING_BANKROLL;
  const hide = inv.share === "safe";
  if (inv.share && !plan.allocations.length) throw new UserError("There's nothing in your plan to share right now.");
  const shareArgs = ["plan", money(inv, "budget") ?? 0, int(inv, "horizon") ?? 0] as const;
  if (inv.view !== "full" && plan.allocations.length) {
    const outputOf = new Map(recipes.map((r) => [r.id, r.outputItemId]));
    const iconId = (a: (typeof plan.allocations)[number]) => (a.kind === "craft" ? (outputOf.get(a.itemOrRecipeId) ?? null) : a.itemOrRecipeId);
    const top = plan.allocations;
    const icons = await iconImages(env.icons, top.slice(0, INVEST_ON_CARD).map(iconId).filter((x): x is number => x !== null), CARD_ICON_WAIT_MS, env.fetchIcon);
    const svg = investCardSvg({
      hideGold: hide,
      budget: plan.budget,
      allocated: plan.allocated,
      unallocated: plan.unallocated,
      profit: plan.expectedProfit,
      warning: !plan.actionable ? plan.explanation : defaultCash && !inv.share ? "Cash is still the default amount: set yours with /settings cash" : null,
      footer: marketFooter(ctx, u.preferences.timezone),
      rows: top.map((a) => {
        const m = /^(.+?)\s+([\d,]+)\s*×\s*(.+?)(?:,.*)?$/.exec(a.label);
        const id = iconId(a);
        return {
          verb: m?.[1] ?? (a.kind === "craft" ? "Craft" : "Buy"),
          name: m?.[3] ?? a.label,
          quantity: a.quantity,
          icon: id !== null ? (icons.get(id) ?? null) : null,
          bucket: a.bucket as InvestBucket,
          capital: a.capital,
          profit: a.expectedProfit,
          note: shortReason(hide ? a.reason.replace(/ ?Reduced from .*$/, "") : a.reason),
        };
      }),
    });
    const { files, ...image } = await cardImage(INVEST_CARD, svg);
    const credits = creditsField(referenceCredits(lookup.referenceSources))?.value;
    return withDashboard(env, {
      ephemeral: true,
      embeds: [
        {
          title: image.image ? "" : hide ? "🧭 Investment plan" : `🧭 Investment plan: ${signed(plan.expectedProfit)} est. profit`,
          description: [
            hide ? "🧭 What to buy and craft, in this order. Gold amounts are hidden." : `🧭 Spend **${gs(plan.allocated)}** of ${g(plan.budget)} in this order · keeps ${g(plan.reserve)} in reserve`,
            ...(image.image ? [] : plan.allocations.map((a, i) => hide ? `${i + 1}. ${allocationName(a.label)}: **${signedRoi(a.expectedProfit, a.capital)}**` : `${i + 1}. ${a.label}: ${gs(a.capital)} → **${signed(a.expectedProfit)}**`)),
            credits && `-# ${credits}`,
          ].filter(Boolean).join("\n"),
          color: plan.actionable ? COLORS.ok : COLORS.warn,
          ...image,
          ...(image.image ? {} : { footer: marketFooter(ctx, u.preferences.timezone) }),
        },
      ],
      ...(files ? { files } : {}),
      controls: [
        [
          { kind: "button", id: cid("m", "invest"), label: "Refresh", emoji: "🔄", style: "secondary" },
          { kind: "button", id: cid("v", "i", money(inv, "budget") ?? 0, int(inv, "horizon") ?? undefined), label: "Details", emoji: "📋", style: "secondary" },
          shareChoiceButton(...shareArgs),
        ],
      ],
    });
  }
  return withDashboard(env, {
    ephemeral: true,
    embeds: [
      {
        title: `🧭 Investment plan: ${g(plan.budget)} to invest${plan.allocations.length ? ` · ${signed(plan.expectedProfit)} est. profit` : ""}`,
        description: [
          plan.actionable ? plan.explanation : `⚠️ ${plan.explanation}`,
          plan.allocations.length ? `Spend **${gs(plan.allocated)}**, keep ${gs(plan.unallocated)} unspent. Profit assumes everything sells.` : null,
          defaultCash ? `⚠️ Your tracked cash is still the default ${g(plan.cash)} starting amount. Set your real gold with /settings cash.` : null,
        ].filter(Boolean).join("\n"),
        color: plan.actionable ? (plan.noTrade ? COLORS.info : COLORS.ok) : COLORS.warn,
        fields: [
          {
            name: "Budget",
            value: `${g(plan.budget)} of ${g(plan.cash)} tracked cash (${g(plan.reserve)} always kept in reserve${plan.budget < plan.cash - plan.reserve ? `; ${g(plan.cash - plan.reserve - plan.budget)} more available` : ""})`,
          },
          { name: "Max per item", value: g(plan.positionCap), inline: true },
          {
            name: "Limits by type",
            value: dots(`🔨 Crafting ${gs(plan.bucketCaps.crafting)}`, `🧱 Materials ${gs(plan.bucketCaps["liquid-materials"])}`, `🧪 Consumables ${gs(plan.bucketCaps.consumables)}`, `🔁 Flips ${gs(plan.bucketCaps.flips)}`),
          },
          ...plan.allocations.map((a, i) => ({
            name: `${i + 1}. ${a.label}`,
            value: clip(`${BUCKET_ICON[a.bucket] ?? "•"} ${gs(a.capital)} → **${signed(a.expectedProfit)}**\n_${a.reason}_`),
          })),
          ...[creditsField(referenceCredits(lookup.referenceSources))].filter((f): f is EmbedField => f !== null),
        ],
        footer: marketFooter(ctx, u.preferences.timezone),
      },
    ],
    ...(plan.allocations.length ? { controls: [[{ kind: "button", id: cid("m", "invest"), label: "Picture", emoji: "🖼️", style: "secondary" }, shareChoiceButton(...shareArgs)]] } : {}),
  });
}

const INVEST_CARD = "invest.png";

/** "Buy 40 × Copper Bar, …" → "Buy Copper Bar": what to do, without how many. */
const allocationName = (label: string) => label.replace(/\s+[\d,]+\s*×\s*/, " ").replace(/,.*$/, "");

/** "Eligible (unverified); safe bet; 26 competing unit(s) listed." → "safe bet · 26 rivals" */
function shortReason(reason: string): string {
  return reason
    .replace(/^Eligible( \(unverified\))?;\s*/i, "")
    .replace(/(\d+) competing unit\(s\) listed/g, "$1 rivals")
    .split(/;\s*|\.\s+/)
    .map((p) => p.trim().replace(/\.$/, ""))
    .filter(Boolean)
    .slice(0, 3)
    .join(" · ");
}

const BUCKET_ICON: Record<string, string> = { crafting: "🔨", "liquid-materials": "🧱", consumables: "🧪", flips: "🔁" };

async function positionLine(env: CommandEnv, u: UserCtx, itemId: number): Promise<string> {
  const pos = (await env.ledger.positions(u.userId)).find((p) => p.itemId === itemId);
  const account = await env.ledger.account(u.userId);
  return dots(`📦 Holding ${pos?.quantity ?? 0}${pos ? ` (avg cost ${g(Math.floor(pos.totalCostCopper / pos.quantity))})` : ""}`, `💵 Cash ${g(account.cashCopper)}`);
}

async function buy(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const item = await itemOrExplain(env, reqStr(inv, "item"));
  const quantity = reqInt(inv, "quantity");
  const unitPrice = reqMoney(inv, "price");
  const r = await env.ledger.buy(u.userId, { itemId: item.id, quantity, unitPrice }, writeMeta(inv, str(inv, "notes")));
  return withIcon(env, {
    ephemeral: true,
    embeds: [
      {
        title: `🛒 Bought ${quantity} × ${item.name}`,
        description: `**${g(quantity * unitPrice)}** total (${g(unitPrice)} each)\n${await positionLine(env, u, item.id)}${duplicateNote(r)}`,
        footer: `Transaction #${r.transaction.id} · /undo reverses it`,
        color: COLORS.ok,
      },
    ],
  }, item.id);
}

async function craftRecord(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const recipe = await recipeOrExplain(env, reqStr(inv, "recipe"));
  const crafts = int(inv, "crafts") ?? 1;
  const r = await env.ledger.craft(u.userId, { recipeId: recipe.id, crafts, outputQuantity: int(inv, "output") }, writeMeta(inv));
  const items = new Map((await getItems(env.db, r.transaction.effects.items.map((i) => i.itemId))).map((i) => [i.id, i.name]));
  const consumed = r.transaction.effects.items.filter((i) => i.quantity < 0).map((i) => `${-i.quantity} ${items.get(i.itemId) ?? i.itemId}`);
  const made = r.transaction.effects.items.find((i) => i.quantity > 0)!;
  return withIcon(env, {
    ephemeral: true,
    embeds: [
      {
        title: `🔨 Crafted ${crafts}× ${recipe.name}`,
        description: [
          `✨ Made **${made.quantity} ${items.get(made.itemId)}**: cost basis ${g(made.cost)} (${g(Math.floor(made.cost / made.quantity))} each)`,
          `🧱 Used ${consumed.join(", ")}`,
        ].join("\n") + duplicateNote(r),
        footer: `Transaction #${r.transaction.id} · /undo reverses it`,
        color: COLORS.ok,
      },
    ],
  }, recipe.outputItemId);
}

async function list(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const item = await itemOrExplain(env, reqStr(inv, "item"));
  const quantity = reqInt(inv, "quantity");
  const unitPrice = reqMoney(inv, "price");
  const deposit = money(inv, "deposit") ?? 0;
  const r = await env.ledger.list(u.userId, { itemId: item.id, quantity, unitPrice, deposit }, writeMeta(inv));
  const listingId = r.transaction.effects.listings[0]?.listingId;
  const gross = quantity * unitPrice;
  return withIcon(env, {
    ephemeral: true,
    embeds: [
      {
        title: `🏷️ Listed ${quantity} × ${item.name}`,
        description: [
          dots(`**${g(unitPrice)}** each`, deposit && `deposit ${g(deposit)}`),
          `If it all sells: ${g(gross)}, about **${g(gross - ahCut(gross, u.settings.ahCutBps))}** after the AH cut.`,
          `This is not a sale yet: use /sell when it sells.`,
        ].join("\n") + duplicateNote(r),
        footer: `Listing #${listingId} · transaction #${r.transaction.id}`,
        color: COLORS.ok,
      },
    ],
  }, item.id);
}

async function unlist(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const reason = reqStr(inv, "reason");
  if (reason !== "cancelled" && reason !== "expired") throw new UserError("reason must be cancelled or expired");
  const r = await env.ledger.unlist(u.userId, { listingId: reqInt(inv, "listing"), reason }, writeMeta(inv));
  return {
    ephemeral: true,
    embeds: [
      {
        title: `↩️ Listing #${inv.options.listing} ${reason}`,
        description: `📦 The items are back in your inventory.\n💸 Deposit lost: ${g(r.transaction.effects.realizedExpenses)} (counted as an expense).${duplicateNote(r)}`,
        color: COLORS.ok,
      },
    ],
  };
}

async function sell(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const item = await itemOrExplain(env, reqStr(inv, "item"));
  const quantity = reqInt(inv, "quantity");
  const unitPrice = reqMoney(inv, "price");
  const r = await env.ledger.sell(u.userId, { itemId: item.id, quantity, unitPrice, fee: money(inv, "fee"), listingId: int(inv, "listing") }, writeMeta(inv));
  const t = r.transaction;
  const e = t.effects;
  const refund = e.cash - e.realizedProceeds;
  return withIcon(env, {
    ephemeral: true,
    embeds: [
      {
        title: `💸 Sold ${quantity} × ${item.name}`,
        description: [
          `${t.realizedPnlDeltaCopper >= 0 ? "📈" : "📉"} Profit **${t.realizedPnlDeltaCopper > 0 ? "+" : ""}${g(t.realizedPnlDeltaCopper)}**`,
          dots(`${g(unitPrice)} each`, `gross ${g(t.grossCopper!)}`, `AH fee ${g(t.feeCopper!)}`, `net ${g(e.realizedProceeds)}`, refund && `deposit back ${g(refund)}`),
          `Cost of the units sold: ${g(e.realizedCost)}`,
          await positionLine(env, u, item.id),
        ].join("\n") + duplicateNote(r),
        color: t.realizedPnlDeltaCopper >= 0 ? COLORS.ok : COLORS.warn,
        footer: `Transaction #${t.id} · /undo reverses it`,
      },
    ],
  }, item.id);
}

async function portfolio(env: CommandEnv, inv: Invocation): Promise<Reply> {
  const view = await getPortfolioView(env, inv.caller.discordUserId);
  const p = view.portfolio;
  const active = view.listings.filter((l) => l.status === "active");
  if (inv.view !== "full") return portfolioCard(env, view, inv.share);
  if (inv.share === "safe") return portfolioWithoutGold(view);
  return withDashboard(env, {
    ephemeral: true,
    embeds: [
      {
        title: "📒 Portfolio",
        color: view.reconciliation.ok ? COLORS.info : COLORS.error,
        description: [
          view.reconciliation.ok ? "" : `⚠️ Ledger check failed: ${view.reconciliation.issues.join("; ")}`,
          `Worth about **${gs(p.projected.netLiquidationValue)}** if you sold everything now.`,
        ].filter(Boolean).join("\n"),
        fields: [
          { name: "💵 Cash", value: g(p.cash), inline: true },
          { name: "📦 Inventory cost", value: g(p.costBasis), inline: true },
          { name: "🏦 Deposits held", value: g(p.depositsHeld), inline: true },
          {
            name: "✅ Realized profit",
            value: `**${g(p.realized.pnl)}**\n_proceeds ${g(p.realized.proceeds)} − cost ${g(p.realized.costOfGoodsSold)} − expenses ${g(p.realized.expenses)}_`,
            inline: true,
          },
          {
            name: "⏳ Unrealized (if sold)",
            value: `**${signed(p.projected.unrealizedPnl)}**\n_inventory ≈ ${gs(p.projected.inventoryValue)} after fees_`,
            inline: true,
          },
          {
            name: "Holdings",
            value: p.positions.length
              ? clip(
                  p.positions
                    .map((x) => `**${x.quantity}** ${x.name}${x.listedQuantity ? ` (${x.listedQuantity} listed)` : ""} · avg ${g(x.averageCost)}${x.projectedValue !== null ? ` · worth ≈ ${gs(x.projectedValue)}` : ""}`)
                    .join("\n"),
                )
              : "Nothing yet.",
          },
          {
            name: "On the auction house",
            value: active.length ? clip(active.map((l) => `#${l.id} · **${l.quantity}**/${l.originalQuantity} ${l.name} at ${g(l.unitPriceCopper)}`).join("\n")) : "Nothing listed.",
          },
          ...[creditsField(view.credits)].filter((f): f is EmbedField => f !== null),
        ],
        footer: `${view.market.label} · ${view.market.source} · prices from ${view.market.snapshotAt ?? "no snapshot"}${view.market.freshness.ageMs !== null ? `, ${formatAge(view.market.freshness.ageMs)} old` : ""}${view.market.freshness.status === "fresh" ? "" : ` (${view.market.freshness.status})`}`,
      },
    ],
    controls: portfolioComponents(p.positions, active),
  });
}

const CARD_HOLDINGS = 4;

/** /portfolio as a picture: what everything is worth, four numbers, and the top holdings with icons. */
async function portfolioCard(env: CommandEnv, view: Awaited<ReturnType<typeof getPortfolioView>>, share: Invocation["share"]): Promise<Reply> {
  const p = view.portfolio;
  const hide = share === "safe";
  const active = view.listings.filter((l) => l.status === "active");
  const bps = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 10_000) : null);
  const held = [...p.positions].filter((x) => x.quantity > 0).sort((a, b) => (b.projectedValue ?? b.totalCost) - (a.projectedValue ?? a.totalCost));
  const top = held.slice(0, CARD_HOLDINGS);
  const icons = await iconImages(env.icons, top.map((x) => x.itemId), CARD_ICON_WAIT_MS, env.fetchIcon);
  const warning = view.reconciliation.ok ? null : "Ledger check failed: tap Details to see why";
  const footer = dots(view.market.label, !hide && view.market.source, view.market.freshness.ageMs !== null && `prices ${formatAge(view.market.freshness.ageMs)} old`);
  const svg = portfolioCardSvg({
    worth: hide ? null : p.projected.netLiquidationValue,
    cash: hide ? null : p.cash,
    inItems: hide ? null : p.costBasis,
    realized: hide ? null : p.realized.pnl,
    unrealized: hide ? null : p.projected.unrealizedPnl,
    realizedBps: bps(p.realized.pnl, p.realized.costOfGoodsSold),
    unrealizedBps: bps(p.projected.unrealizedPnl, p.costBasis),
    rows: top.map((x) => ({
      name: x.name,
      icon: icons.get(x.itemId) ?? null,
      quantity: x.quantity,
      listed: x.listedQuantity,
      worth: hide ? null : x.projectedValue,
      changeBps: x.projectedPnl !== null ? bps(x.projectedPnl, x.totalCost) : null,
    })),
    more: held.length - top.length,
    warning: hide ? null : warning,
    footer,
  });
  const { files, ...image } = await cardImage(PORTFOLIO_CARD, svg);
  const credits = creditsField(view.credits)?.value;
  const line = hide
    ? "Gold amounts are hidden."
    : dots(`💵 Cash **${g(p.cash)}**`, `worth **${gs(p.projected.netLiquidationValue)}**`);
  const fallback = image.image ? [] : top.map((x) => `**${x.quantity}** ${x.name}${!hide && x.projectedValue !== null ? ` · ≈ ${gs(x.projectedValue)}` : ""}`);
  return withDashboard(env, {
    ephemeral: true,
    embeds: [
      {
        title: image.image ? "" : "📒 Portfolio",
        description: [view.reconciliation.ok || hide ? "" : `⚠️ ${warning}`, line, ...fallback, credits && `-# ${credits}`].filter(Boolean).join("\n"),
        color: view.reconciliation.ok ? COLORS.info : COLORS.error,
        ...image,
        ...(image.image ? {} : { footer }),
      },
    ],
    ...(files ? { files } : {}),
    controls: share
      ? undefined
      : [
          ...(portfolioComponents(p.positions, active) ?? []).slice(0, -1),
          ...(held.length ? [[{ kind: "select" as const, id: cid("io"), placeholder: "📈 Open a holding's chart and signals…", options: held.slice(0, 25).map((x) => ({ label: clip(x.name, 100), value: String(x.itemId) })) }]] : []),
          [
            { kind: "button", id: cid("po"), label: "Refresh", emoji: "🔄", style: "secondary" },
            { kind: "button", id: cid("m", "profit"), label: "Profit", emoji: "📈", style: "secondary" },
            { kind: "button", id: cid("v", "o"), label: "Details", emoji: "📋", style: "secondary" },
            { kind: "button", id: cid("shO"), label: "Share", emoji: "📣", style: "secondary" },
          ],
        ],
  });
}

function portfolioComponents(
  positions: { itemId: number; name: string; quantity: number; listedQuantity: number }[],
  active: { itemId: number; quantity: number; unitPriceCopper: number }[],
): Reply["controls"] {
  const rows: NonNullable<Reply["controls"]> = [];
  const held = positions.filter((x) => x.quantity > 0).slice(0, 25);
  if (held.length) {
    rows.push([
      {
        kind: "select",
        id: cid("sp"),
        placeholder: "💸 Sold something? Record it…",
        options: held.map((x) => {
          const listing = active.find((l) => l.itemId === x.itemId);
          return { label: clip(x.name, 100), value: `${x.itemId}:${listing?.quantity ?? x.quantity}:${listing?.unitPriceCopper ?? 0}`, description: `${x.quantity} held${x.listedQuantity ? `, ${x.listedQuantity} listed` : ""}` };
        }),
      },
    ]);
    const unlisted = held.filter((x) => x.quantity > x.listedQuantity);
    if (unlisted.length)
      rows.push([
        {
          kind: "select",
          id: cid("lp"),
          placeholder: "🏷️ Put something up? Record the listing…",
          options: unlisted.map((x) => ({ label: clip(x.name, 100), value: `${x.itemId}:${x.quantity - x.listedQuantity}:0`, description: `${x.quantity - x.listedQuantity} not listed` })),
        },
      ]);
  }
  rows.push([
    { kind: "button", id: cid("v", "o"), label: "Refresh", emoji: "🔄", style: "secondary" },
    { kind: "button", id: cid("m", "profit"), label: "Profit", emoji: "📈", style: "secondary" },
    { kind: "button", id: cid("po"), label: "Picture", emoji: "🖼️", style: "secondary" },
    { kind: "button", id: cid("shO"), label: "Share", emoji: "📣", style: "secondary" },
  ]);
  return rows;
}

/** A portfolio for the channel: what the player holds and how it is going, in percent, with no gold amounts. */
function portfolioWithoutGold(view: Awaited<ReturnType<typeof getPortfolioView>>): Reply {
  const p = view.portfolio;
  const pctOf = (part: number, whole: number) => (whole > 0 ? roi(Math.round((part / whole) * 10_000)) : null);
  const realized = pctOf(p.realized.pnl, p.realized.costOfGoodsSold);
  const unrealized = pctOf(p.projected.unrealizedPnl, p.costBasis);
  const plus = (s: string | null, n: number) => (s === null ? "nothing yet" : `**${n > 0 ? "+" : ""}${s}**`);
  return {
    ephemeral: false,
    embeds: [
      {
        title: "📒 Portfolio",
        description: "Gold amounts are hidden.",
        color: COLORS.info,
        fields: [
          { name: "✅ Return on sales", value: plus(realized, p.realized.pnl), inline: true },
          { name: "⏳ Holdings if sold now", value: plus(unrealized, p.projected.unrealizedPnl), inline: true },
          {
            name: "Holding",
            value: p.positions.length ? clip(p.positions.map((x) => `${x.name}${x.listedQuantity ? " (on the AH)" : ""}`).join("\n")) : "Nothing yet.",
          },
          ...[creditsField(view.credits)].filter((f): f is EmbedField => f !== null),
        ],
        footer: view.market.label,
      },
    ],
  };
}

const SHARE_CHOICES = {
  o: { title: "📣 Share your portfolio", hidden: "shows what you hold and your returns in percent", full: "includes your cash, costs and profit" },
  plan: { title: "📣 Share your plan", hidden: "shows what to buy and craft, with returns in percent", full: "includes your budget, quantities and profit" },
  profit: { title: "📣 Share your profit", hidden: "shows your sales and returns in percent", full: "includes your costs and profit in gold" },
} as const;

/** Ask what to share from a screen about the player's own gold before posting anything. */
export function shareChoice(kind = "o", ...args: string[]): Reply | null {
  if (!Object.hasOwn(SHARE_CHOICES, kind)) return null;
  const text = SHARE_CHOICES[kind as keyof typeof SHARE_CHOICES];
  return {
    ephemeral: true,
    embeds: [
      {
        title: text.title,
        description: `Everyone in the channel will see it.\n🙈 **Hide gold** ${text.hidden}.\n💰 **Show everything** ${text.full}.`,
        color: COLORS.info,
      },
    ],
    controls: [
      [
        { kind: "button", id: cid("sh", kind, "h", ...args), label: "Hide gold", emoji: "🙈", style: "primary" },
        { kind: "button", id: cid("sh", kind, "f", ...args), label: "Show everything", emoji: "💰", style: "secondary" },
      ],
    ],
  };
}

/** 🧰 More: everything that isn't on the market board. */
function menu(): Reply {
  return {
    ephemeral: true,
    embeds: [
      {
        title: "🧰 More",
        description: "💰 **Deals** to flip now · 🏪 **Vendor flips** to buy and sell to a vendor · 🔨 **Crafts** worth making · 🧭 **Plan** for your gold · 📒 **Portfolio** and 📈 **Profit** for what you hold and made · 📊 **Market** and 🏦 **Economy** for the big picture · 🛡️ **Character** and ⬆️ **Upgrades** for your gear.",
        color: COLORS.info,
      },
    ],
    controls: [
      [
        { kind: "button", id: cid("hm"), label: "Browse", emoji: "🗂️", style: "primary" },
        { kind: "button", id: cid("m", "deals"), label: "Deals", emoji: "💰", style: "success" },
        { kind: "button", id: cid("m", "deals", "vendor"), label: "Vendor flips", emoji: "🏪", style: "success" },
        { kind: "button", id: cid("m", "craft", "opportunities"), label: "Crafts", emoji: "🔨", style: "secondary" },
        { kind: "button", id: cid("m", "invest"), label: "Plan", emoji: "🧭", style: "secondary" },
      ],
      [
        { kind: "button", id: cid("m", "portfolio"), label: "Portfolio", emoji: "📒", style: "secondary" },
        { kind: "button", id: cid("m", "profit"), label: "Profit", emoji: "📈", style: "secondary" },
        { kind: "button", id: cid("m", "market"), label: "Market", emoji: "📊", style: "secondary" },
        { kind: "button", id: cid("m", "settings", "view"), label: "Settings", emoji: "⚙️", style: "secondary" },
        { kind: "button", id: cid("h"), label: "Help", emoji: "❓", style: "secondary" },
      ],
      [
        { kind: "button", id: cid("m", "economy"), label: "Economy", emoji: "🏦", style: "secondary" },
        { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "secondary" },
        { kind: "button", id: cid("m", "character"), label: "Character", emoji: "🛡️", style: "secondary" },
        { kind: "button", id: cid("m", "character", "upgrades"), label: "Upgrades", emoji: "⬆️", style: "secondary" },
        { kind: "button", id: SETUP_START, label: "Setup", emoji: "🚀", style: "secondary" },
      ],
    ],
  };
}

async function profit(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const days = int(inv, "days") ?? 7;
  const now = env.now();
  const r = await env.ledger.profit(u.userId, { since: new Date(now.getTime() - days * 86_400_000), timeZone: u.preferences.timezone });
  const p = await env.ledger.portfolio(u.userId);
  const span = `last ${days} day${days === 1 ? "" : "s"}`;
  const sales = `${r.total.sales} sale${r.total.sales === 1 ? "" : "s"}`;
  if (inv.share === "safe") {
    return {
      ephemeral: true,
      embeds: [
        {
          title: `${r.total.pnl >= 0 ? "📈" : "📉"} Profit, ${span}${r.total.cost > 0 ? `: ${signedRoi(r.total.pnl, r.total.cost)}` : ""}`,
          description: [dots(sales, "gold amounts are hidden"), p.realized.costOfGoodsSold > 0 && `All-time return: **${signedRoi(p.realized.pnl, p.realized.costOfGoodsSold)}**. Unsold items aren't counted.`].filter(Boolean).join("\n"),
          color: r.total.pnl >= 0 ? COLORS.ok : COLORS.warn,
          fields: r.days.length ? [{ name: "By day", value: clip(dayBars(r.days.slice(-14), true)) }] : [],
          footer: `Days in ${u.preferences.timezone}`,
        },
      ],
    };
  }
  return {
    ephemeral: true,
    embeds: [
      {
        title: `${r.total.pnl >= 0 ? "📈" : "📉"} Profit, ${span}: ${r.total.pnl > 0 ? "+" : ""}${g(r.total.pnl)}`,
        description: [
          dots(sales, `proceeds ${g(r.total.proceeds)}`, `cost ${g(r.total.cost)}`, `expenses ${g(r.total.expenses)}`),
          `All-time: **${g(p.realized.pnl)}**. Unsold items aren't counted.`,
        ].join("\n"),
        color: r.total.pnl >= 0 ? COLORS.ok : COLORS.warn,
        fields: r.days.length ? [{ name: "By day", value: clip(dayBars(r.days.slice(-14))) }] : [],
        footer: `Days in ${u.preferences.timezone}`,
      },
    ],
    ...(r.days.length || p.realized.pnl !== 0 ? { controls: [[shareChoiceButton("profit", days)]] } : {}),
  };
}

async function undo(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const r = await env.ledger.undo(u.userId, { transactionId: int(inv, "transaction") }, writeMeta(inv));
  return {
    ephemeral: true,
    embeds: [
      {
        title: `↩️ Undid transaction #${r.transaction.reversesId}`,
        description: `Cash and inventory are back to how they were. The original stays in your history.${duplicateNote(r)}`,
        footer: `Correction #${r.transaction.id}`,
        color: COLORS.ok,
      },
    ],
  };
}

/** One line per day with a bar scaled to the largest absolute day. */
function dayBars(days: { day: string; pnl: number; sales: number }[], hideGold = false): string {
  const max = Math.max(1, ...days.map((d) => Math.abs(d.pnl)));
  return days
    .map((d) => {
      const n = d.pnl === 0 ? 0 : Math.max(1, Math.round((Math.abs(d.pnl) / max) * 8));
      const bar = (d.pnl >= 0 ? "🟩" : "🟥").repeat(n) || "▫️";
      return `\`${d.day.slice(5)}\` ${bar}${hideGold ? "" : ` ${d.pnl > 0 ? "+" : ""}${g(d.pnl)}`} (${d.sales})`;
    })
    .join("\n");
}

/** Which sources cover a house, for the settings panel ("✅ Blizzard · ✅ AHledger · ➖ AHPrice"). */
function sourceCoverage(market: MarketService): string {
  const d = market.descriptor;
  const live = { ...d, key: d.key, rulesetId: d.rulesetId };
  const parts: string[] = [];
  if (market.adapter && market.adapter.provider !== "fixture") parts.push(`✅ ${market.adapter.label}`);
  for (const p of market.liveProviders) parts.push(`${p.supports(live) ? "✅" : "➖"} ${p.policy.label}`);
  return parts.join(" · ");
}

function settingsEmbed(u: UserCtx, cash: number, recipes: RecipeInfo[], extra: { notice?: string; houseListings?: string } = {}): Embed {
  const p = u.preferences;
  const house = u.market.descriptor;
  const mismatch = marketMismatch(u.character, house);
  const known = recipes.filter((r) => u.character.knownRecipeIds.includes(r.id)).map((r) => r.name);
  const coverage = sourceCoverage(u.market);
  return {
    title: "⚙️ Settings",
    description: extra.notice,
    color: COLORS.info,
    fields: [
      {
        name: "🏛️ Auction house",
        value: [`**${house.label}** (house ${house.houseId})`, extra.houseListings, coverage ? `Sources: ${coverage}` : undefined].filter(Boolean).join("\n"),
      },
      {
        name: "🧙 Character",
        value: `${u.character.name}, level ${u.character.level} ${[u.character.race, u.character.className].filter(Boolean).join(" ")}${
          u.character.syncedAt ? `\nFrom Blizzard, updated ${formatLocal(u.character.syncedAt, p.timezone)}` : "\nEntered by hand. Tap ✏️ Edit to load it from Blizzard."
        }`,
        inline: true,
      },
      { name: "⛏️ Professions", value: Object.entries(u.character.professions).map(([k, v]) => `${k} ${v}`).join("\n") || "none", inline: true },
      { name: "💰 Cash (tracked)", value: g(cash), inline: true },
      {
        name: "📐 Trading rules",
        value: [
          `🛡️ Reserve ${pct(p.reserveBps)} of cash`,
          `📦 Max ${pct(p.positionCapBps)} in one item`,
          `🎯 Target return ${pct(p.targetRoiBps)}`,
          `🏛️ AH cut ${pct(p.ahCutBps)} · expense allowance ${pct(p.expenseAllowanceBps)}`,
          `🔨 Crafting budget: ${p.craftBudgetCopper === null ? "share of plan" : g(p.craftBudgetCopper)}`,
        ].join("\n"),
      },
      { name: "📜 Known recipes", value: clip(known.join(", ") || "None confirmed. Load your character (✏️ Edit) or use /settings learn.") },
      ...(mismatch ? [{ name: "⚠️ Different auction house", value: mismatch.text }] : []),
      { name: "🕒 Time zone", value: p.timezone, inline: true },
    ],
  };
}

/** A synced character whose own house is not the one the user is looking at, or null. */
export function marketMismatch(
  character: { faction: string | null; ruleset: string | null; name: string },
  market: { key: string; faction: string; ruleset: string; label: string },
): { text: string; theirs: MarketDescriptor } | null {
  const theirs = marketFor(character.ruleset, character.faction);
  if (!theirs || theirs.key === market.key) return null;
  // The neutral (Blackwater) house of the same ruleset is open to both factions.
  if (market.faction === "neutral" && market.ruleset === theirs.ruleset) return null;
  return { text: `${character.name} trades on **${theirs.label}**, but you are looking at ${market.label}. Prices, deals and plans follow the house you pick.`, theirs };
}

const HOUSE_SELECT = "fgl:settings:house";
const EDIT_BUTTON = "fgl:settings:edit";
const RELOAD_BUTTON = "fgl:settings:reload";
const USE_CHARACTER_HOUSE = "fgl:settings:use-character-house";
const EDIT_MODAL = "fgl:settings:modal";

const houseOptions = (current: string) =>
  FOREVER_US_MARKETS.map((m) => ({ label: m.label.replace(/ US$/, ""), value: m.key, description: `House ${m.houseId}`, selected: m.key === current }));

/** The settings panel: an embed plus a house menu and buttons (phone-friendly, one tap each). */
async function settingsPanel(env: CommandEnv, u: UserCtx, notice?: string): Promise<Reply> {
  const recipes = await getRecipes(env.db);
  const account = await env.ledger.account(u.userId);
  const ctx = await u.market.context(env.now());
  const houseListings = ctx.snapshot ? `Listings from ${formatAge(env.now().getTime() - ctx.snapshot.observedAt.getTime())} ago` : "No listings downloaded yet";
  const mismatch = marketMismatch(u.character, u.market.descriptor);
  const buttons: Control[] = [{ kind: "button", id: EDIT_BUTTON, label: "Edit", style: "primary", emoji: "✏️" }];
  if (u.character.blizzardSlug && env.characters) buttons.push({ kind: "button", id: RELOAD_BUTTON, label: "Reload character", style: "secondary", emoji: "🔄" });
  if (mismatch) buttons.push({ kind: "button", id: USE_CHARACTER_HOUSE, label: `Use ${mismatch.theirs.label.replace(/ US$/, "")}`.slice(0, 80), style: "success", emoji: "🏛️" });
  return {
    ephemeral: true,
    embeds: [settingsEmbed(u, account.cashCopper, recipes, { notice, houseListings })],
    controls: [[{ kind: "select", id: HOUSE_SELECT, placeholder: "Choose an auction house", options: houseOptions(u.market.descriptor.key) }], buttons],
  };
}

/** Switch the user's house; start downloading its listings if there are none yet. */
export async function chooseHouse(env: CommandEnv, u: UserCtx, key: string): Promise<string> {
  const m = marketByKey(key);
  if (!m) throw new UserError(`Unknown auction house "${key}".`);
  if (m.key === u.market.descriptor.key) return `Already looking at ${m.label}.`;
  u.preferences = await env.ledger.updatePreferences(u.userId, { marketKey: m.key, region: m.region, faction: m.faction, ruleset: m.ruleset });
  u.market = env.market.forMarket(m);
  const ctx = await u.market.context(env.now());
  let note = `Now looking at **${m.label}**. /price, /deals, /craft and /invest use this house.`;
  if (!ctx.snapshot && u.market.adapter && u.market.adapter.provider !== "fixture") {
    note += env.onMarketSelected
      ? " Its listings are downloading now; they are ready in about 20 seconds."
      : " Its listings arrive with the next hourly download (at :05).";
    env.onMarketSelected?.(u.market);
  }
  return note;
}

/** Apply a Blizzard profile to the user's character row. */
async function applyCharacter(env: CommandEnv, userId: number, c: CharacterSnapshot) {
  return env.ledger.updateCharacter(userId, {
    name: c.surname ? `${c.name} ${c.surname}` : c.name,
    level: c.level,
    className: c.className,
    race: c.race,
    faction: c.faction,
    ruleset: c.ruleset,
    professions: c.professions,
    knownRecipeIds: c.knownRecipeIds,
    blizzardSlug: c.slug,
    syncedAt: env.now(),
  });
}

export async function loadCharacter(env: CommandEnv, u: UserCtx, name: string): Promise<void> {
  if (!env.characters) throw new UserError("Loading a character needs the Blizzard client (BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET in .env).");
  let c: CharacterSnapshot;
  try {
    c = await env.characters.fetchCharacter(name);
  } catch (err) {
    if (err instanceof CharacterNotFoundError) throw new UserError(err.message);
    throw err;
  }
  u.character = await applyCharacter(env, u.userId, c);
}

/**
 * Refresh every character linked to a Blizzard profile (hourly, from the bot).
 * Profiles update when the player logs out, so new recipes appear after a logout.
 */
export async function syncCharacters(env: CommandEnv): Promise<{ slug: string; ok: boolean; error?: string }[]> {
  if (!env.characters) return [];
  const rows = await env.ledger.linkedCharacters();
  const out = [];
  for (const row of rows) {
    try {
      const c = await env.characters.fetchCharacter(row.blizzardSlug!);
      await applyCharacter(env, row.userId, c);
      out.push({ slug: c.slug, ok: true });
    } catch (err) {
      out.push({ slug: row.blizzardSlug!, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}

/** Percent typed in a form ("20", "20%", "12.5") to basis points. */
function percentToBps(raw: string, label: string): number {
  const v = Number(raw.trim().replace(/%$/, ""));
  if (!Number.isFinite(v) || v < 0 || v > 100) throw new UserError(`${label} must be a percentage between 0 and 100.`);
  return Math.round(v * 100);
}

const pctText = (bps: number) => String(bps / 100);

function editModal(u: UserCtx, cash: number): ModalSpec {
  const p = u.preferences;
  return {
    id: EDIT_MODAL,
    title: "Edit settings",
    fields: [
      { kind: "select", id: "house", label: "Auction house", options: houseOptions(u.market.descriptor.key) },
      {
        kind: "text",
        id: "character",
        label: "Character (first name and surname)",
        description: "Loads level, professions and recipes from Blizzard",
        value: u.character.blizzardSlug ? u.character.name : "",
        placeholder: "Aria Stonefield",
        required: false,
      },
      { kind: "text", id: "cash", label: "Gold on hand", description: "What your wallet shows in game, e.g. 14g 20s", value: g(cash), required: false },
      { kind: "text", id: "reserve", label: "Reserve (% of cash kept aside)", value: pctText(p.reserveBps), required: false },
      { kind: "text", id: "target_roi", label: "Target return (%)", value: pctText(p.targetRoiBps), required: false },
    ],
  };
}

async function settings(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const sub = inv.subcommand ?? "view";
  let notice: string | undefined;
  if (sub === "cash") {
    const amount = reqMoney(inv, "amount");
    const r = await env.ledger.setCash(u.userId, amount, writeMeta(inv));
    return {
      ephemeral: true,
      embeds: [{ title: "Cash updated", description: `Tracked cash is now ${g(amount)} (adjustment ${g(r.transaction.cashDeltaCopper)}, recorded as #${r.transaction.id}; /undo reverses it).${duplicateNote(r)}`, color: COLORS.ok }],
    };
  }
  if (sub === "house") notice = await chooseHouse(env, u, reqStr(inv, "house"));
  if (sub === "character") await loadCharacter(env, u, reqStr(inv, "name"));
  if (sub === "learn") {
    const recipe = await recipeOrExplain(env, reqStr(inv, "recipe"));
    const set = new Set(u.character.knownRecipeIds);
    if (bool(inv, "forget")) set.delete(recipe.id);
    else set.add(recipe.id);
    u.character = await env.ledger.updateCharacter(u.userId, { knownRecipeIds: [...set].sort((a, b) => a - b) });
  }
  if (sub === "set") {
    const patch: Partial<PreferencesRow> = {};
    const bps = (name: string) => {
      const v = num(inv, name);
      return v === undefined ? undefined : Math.round(v * 100);
    };
    const reserve = bps("reserve");
    if (reserve !== undefined) patch.reserveBps = reserve;
    const cap = bps("position_cap");
    if (cap !== undefined) patch.positionCapBps = cap;
    const roi = bps("target_roi");
    if (roi !== undefined) patch.targetRoiBps = roi;
    const cut = bps("ah_cut");
    if (cut !== undefined) patch.ahCutBps = cut;
    const craftBudget = str(inv, "craft_budget");
    if (craftBudget !== undefined) patch.craftBudgetCopper = craftBudget.toLowerCase() === "none" ? null : parseMoney(craftBudget);
    const tz = str(inv, "timezone");
    if (tz !== undefined) {
      if (!isValidTimeZone(tz)) throw new UserError(`"${tz}" is not a valid IANA time zone (for example America/Chicago).`);
      patch.timezone = tz;
    }
    if (Object.keys(patch).length) u.preferences = await env.ledger.updatePreferences(u.userId, patch);
    const professions = { ...u.character.professions };
    let professionChanged = false;
    for (const p of ["mining", "blacksmithing"]) {
      const v = int(inv, p);
      if (v !== undefined) {
        professions[p] = v;
        professionChanged = true;
      }
    }
    const level = int(inv, "level");
    if (professionChanged || level !== undefined) {
      u.character = await env.ledger.updateCharacter(u.userId, { professions, ...(level !== undefined ? { level } : {}) });
    }
  }
  return settingsPanel(env, u, notice);
}

/** A click on a menu or button, or a submitted modal, under a bot reply. */
export interface ComponentInvocation {
  customId: string;
  /** Chosen values of a select menu. */
  values?: string[];
  /** Submitted modal: text fields by id, and select fields as their first chosen value. */
  fields?: Record<string, string>;
  interactionId: string;
  caller: Caller;
}

/** What to do with a component interaction: show a modal, or replace the panel it came from. */
export type ComponentResult = { modal: ModalSpec } | { update: Reply };

export async function handleComponent(env: CommandEnv, c: ComponentInvocation): Promise<ComponentResult> {
  // Alert buttons also work under a DM, so they check access themselves.
  if (isAlertComponent(c.customId)) return handleAlertComponent(env, c);
  const auth = authorize(env, c.caller);
  if (!auth.ok) return { update: errorReply(auth.reason) };
  if (isSetupComponent(c.customId)) return handleSetupComponent(env, c);
  try {
    const u = await userCtx(env, c.caller);
    const meta = { interactionId: c.interactionId, source: "discord" as const, occurredAt: undefined, notes: "settings form" };
    switch (c.customId) {
      case HOUSE_SELECT:
        return { update: await settingsPanel(env, u, await chooseHouse(env, u, c.values?.[0] ?? "")) };
      case USE_CHARACTER_HOUSE: {
        const theirs = marketFor(u.character.ruleset, u.character.faction);
        if (!theirs) throw new UserError("Load your character first (✏️ Edit).");
        return { update: await settingsPanel(env, u, await chooseHouse(env, u, theirs.key)) };
      }
      case RELOAD_BUTTON:
        if (!u.character.blizzardSlug) throw new UserError("No character is linked yet. Tap ✏️ Edit and enter your character's name.");
        await loadCharacter(env, u, u.character.blizzardSlug);
        return { update: await settingsPanel(env, u, `Reloaded ${u.character.name} from Blizzard.`) };
      case EDIT_BUTTON: {
        const account = await env.ledger.account(u.userId);
        return { modal: editModal(u, account.cashCopper) };
      }
      case EDIT_MODAL: {
        const f = c.fields ?? {};
        const done: string[] = [];
        const name = f.character?.trim();
        if (name && characterSlug(name) !== u.character.blizzardSlug) {
          await loadCharacter(env, u, name);
          done.push(`loaded ${u.character.name} from Blizzard`);
        }
        const patch: Partial<PreferencesRow> = {};
        if (f.reserve?.trim() && percentToBps(f.reserve, "Reserve") !== u.preferences.reserveBps) patch.reserveBps = percentToBps(f.reserve, "Reserve");
        if (f.target_roi?.trim() && percentToBps(f.target_roi, "Target return") !== u.preferences.targetRoiBps) patch.targetRoiBps = percentToBps(f.target_roi, "Target return");
        if (Object.keys(patch).length) {
          u.preferences = await env.ledger.updatePreferences(u.userId, patch);
          done.push("updated trading rules");
        }
        if (f.cash?.trim()) {
          const amount = parseMoney(f.cash);
          const account = await env.ledger.account(u.userId);
          if (amount !== account.cashCopper) {
            const r = await env.ledger.setCash(u.userId, amount, meta);
            done.push(`set cash to ${g(amount)} (#${r.transaction.id}; /undo reverses it)`);
          }
        }
        let houseNote: string | undefined;
        if (f.house && f.house !== u.market.descriptor.key) houseNote = await chooseHouse(env, u, f.house);
        const summary = done.length ? `Saved: ${done.join(", ")}.` : houseNote ? undefined : "Nothing changed.";
        return { update: await settingsPanel(env, u, [summary, houseNote].filter(Boolean).join("\n")) };
      }
    }
    return { update: errorReply("That button is no longer supported. Run /settings again.") };
  } catch (err) {
    if (err instanceof UserError || err instanceof MoneyError) return { update: errorReply(err.message) };
    if (err instanceof LedgerError) return { update: errorReply(ledgerMessage(err)) };
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

export async function execute(env: CommandEnv, inv: Invocation): Promise<Reply> {
  // Someone's very first command also offers the guided setup.
  const firstRun = authorize(env, inv.caller).ok && !(await env.ledger.getUserByDiscordId(inv.caller.discordUserId));
  return withNextSteps(inv.name, inv.subcommand ?? (inv.name === "settings" ? "view" : undefined), withWelcome(await executeCommand(env, inv), firstRun));
}

async function executeCommand(env: CommandEnv, inv: Invocation): Promise<Reply> {
  const spec = findCommand(inv.name);
  if (!spec) return errorReply(`Unknown command /${inv.name}`);
  const auth = authorize(env, inv.caller);
  if (!auth.ok) return errorReply(auth.reason);
  try {
    if (inv.name === "ping") return await ping(env);
    if (inv.name === "menu" && inv.subcommand === "more") return menu();
    if (inv.name === "help") return typeof inv.options.command === "string" && inv.options.command ? helpCard(inv.options.command) : helpOverview();
    if (inv.name === "search" && !str(inv, "item")) return { ephemeral: true, embeds: [], modal: searchForm() };
    const u = await userCtx(env, inv.caller);
    if (inv.name === "setup") return await setupStart(env, u);
    // The market board is the starting screen: /menu, 🏠 Home and /browse with no category all open it.
    if (inv.name === "menu") return await marketBoard(env, u, !!inv.share);
    if (inv.name === "panel") return await createPanel(env, u, inv.caller.channelId, inv.caller.guildId, bool(inv, "gold"));
    switch (inv.name) {
      case "price":
      case "search": {
        const card = await price(env, inv, u);
        // Opened from a list of stats: what the item does comes first.
        return inv.options.stats ? await withStats(env, u, card, Number(inv.options.item)) : card;
      }
      case "market":
        return await market(env, u, !!inv.share);
      case "browse":
        return await browse(env, { category: str(inv, "category"), sort: str(inv, "sort"), page: int(inv, "page"), show: str(inv, "show") }, u);
      case "timing":
        return await timing(env, inv, u);
      case "economy":
        return await economy(env, u);
      case "character":
        return await characterCommand(env, { name: str(inv, "name"), show: inv.subcommand ?? str(inv, "show"), share: !!inv.share }, u);
      case "source": {
        const item = reqStr(inv, "item");
        const id = Number(/^(?:item|quest):(\d+)$/.exec(item)?.[1]);
        if (inv.subcommand === "all" && id) return await itemSourceReply(env, id, u, { list: true });
        if (item.startsWith("quest:") && id) return await questChainReply(env, id, u, int(inv, "reward"), !!inv.share);
        return await sourceCommand(env, item, u);
      }
      case "deals":
        return inv.subcommand === "vendor" ? await vendorFlips(env, u, !!inv.share) : await deals(env, inv, u);
      case "backtest":
        return await backtest(env, inv, u);
      case "craft":
        return inv.subcommand === "record" ? await craftRecord(env, inv, u) : await craftOpportunities(env, inv, u);
      case "invest":
        return await invest(env, inv, u);
      case "buy":
        return await buy(env, inv, u);
      case "list":
        return await list(env, inv, u);
      case "unlist":
        return await unlist(env, inv, u);
      case "sell":
        return await sell(env, inv, u);
      case "portfolio":
        return await portfolio(env, inv);
      case "profit":
        return await profit(env, inv, u);
      case "undo":
        return await undo(env, inv, u);
      case "settings":
        return await settings(env, inv, u);
      case "watch":
        return await watchCommand(env, inv, u);
      case "alerts":
        return await alertsCommand(env, inv, u);
    }
    return errorReply(`/${inv.name} is not implemented`);
  } catch (err) {
    if (err instanceof UserError || err instanceof MoneyError) return errorReply(err.message);
    if (err instanceof LedgerError) return errorReply(ledgerMessage(err));
    throw err;
  }
}

function ledgerMessage(err: LedgerError): string {
  const shortfalls = err.details?.shortfalls as { itemId: number; needed: number; available: number }[] | undefined;
  if (shortfalls?.length) {
    return `${err.message}:\n${shortfalls.map((s) => `• item ${s.itemId}: need ${s.needed}, have ${s.available} unlisted`).join("\n")}\nNothing was recorded.`;
  }
  const msg = /[.!?]$/.test(err.message) ? err.message : `${err.message}.`;
  return `${msg}${err.code === "insufficient_stock" || err.code === "insufficient_cash" ? " Nothing was recorded." : ""}`;
}

/** Autocomplete for item and recipe options (max 25 choices, per Discord). */
export async function autocomplete(env: CommandEnv, kind: "item" | "recipe" | "source", query: string): Promise<{ name: string; value: string }[]> {
  if (kind === "source") return sourceChoices(env, query);
  if (kind === "item") {
    const rows = await searchItems(env.db, query, 25);
    return rows.map((r) => ({ name: `${r.name} (${r.id})`.slice(0, 100), value: String(r.id) }));
  }
  const q = query.trim().toLowerCase();
  const recipes = await getRecipes(env.db);
  return recipes
    .filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.id) === q)
    .slice(0, 25)
    .map((r) => ({ name: `${r.name} (${r.profession} ${r.skillRequired})`.slice(0, 100), value: String(r.id) }));
}

