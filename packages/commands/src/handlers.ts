import { MoneyError, formatAge, isValidTimeZone, parseMoney } from "@fgl/core";
import type { Db } from "@fgl/db";
import {
  ahCut,
  DEFAULT_TRADING_SETTINGS,
  findCraftOpportunities,
  findDeals,
  planCaps,
  planInvestment,
  viewItemMarket,
  type DealInput,
  type RecipeInfo,
  type TradingSettings,
} from "@fgl/engine";
import { DEFAULT_STARTING_BANKROLL, Ledger, LedgerError, type CharacterRow, type OpResult, type PreferencesRow } from "@fgl/ledger";
import { countSnapshots, findMissingHours, getItems, getRecipes, policyFor, resolveItem, searchItems, type ItemRow, type MarketContext, type MarketService, type ProviderId, type ProviderPolicy } from "@fgl/market";
import { findCommand } from "./spec";
import { getPortfolioView } from "./dashboard";
import { cid } from "./ids";
import { searchForm } from "./interactions";
import { COLORS, clip, confidence, dots, errorReply, g, gs, marketFooter, pct, roi, sellTime, signed, type Embed, type EmbedField, type Reply } from "./render";

export interface Caller {
  discordUserId: string;
  displayName?: string;
  guildId: string | null;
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
  /** Defaults for a newly created character (e.g. recipes known in the fixture). */
  defaultCharacter?: Partial<Pick<CharacterRow, "name" | "level" | "className" | "professions" | "knownRecipeIds">>;
}

export type OptionValue = string | number | boolean | undefined;

export interface Invocation {
  name: string;
  subcommand?: string;
  options: Record<string, OptionValue>;
  /** Discord interaction id: the idempotency key for ledger writes. */
  interactionId: string;
  caller: Caller;
}

class UserError extends Error {}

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

async function itemOrExplain(env: CommandEnv, query: string): Promise<ItemRow> {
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

interface UserCtx {
  userId: number;
  preferences: PreferencesRow;
  character: CharacterRow;
  settings: TradingSettings;
}

async function userCtx(env: CommandEnv, caller: Caller): Promise<UserCtx> {
  const user = await env.ledger.ensureUser(caller.discordUserId, { displayName: caller.displayName, character: env.defaultCharacter });
  const { preferences, character } = await env.ledger.profile(user.id);
  return { userId: user.id, preferences, character, settings: settingsFromPreferences(preferences) };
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

/** Several items match: let the player pick one from a menu instead of retyping. */
async function itemPicker(env: CommandEnv, query: string, qty: number): Promise<Reply> {
  const rows = await searchItems(env.db, query, 25);
  return {
    ephemeral: true,
    embeds: [{ title: `🔎 ${rows.length}${rows.length === 25 ? "+" : ""} items match "${clip(query, 60)}"`, description: "Pick one below, or search again with more of the name.", color: COLORS.info }],
    components: [
      [{ kind: "select", id: cid("pk", qty), placeholder: "Choose an item", options: rows.map((r) => ({ label: clip(r.name, 100), value: String(r.id), description: `Item ${r.id}` })) }],
      [{ kind: "button", id: cid("s"), label: "Search again", emoji: "🔎" }],
    ],
  };
}

async function price(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const query = reqStr(inv, "item");
  const qty = int(inv, "quantity") ?? 1;
  if (qty <= 0) throw new UserError("quantity must be at least 1");
  const found = await resolveItem(env.db, query);
  if (found.kind === "not-found") {
    return { ...errorReply(`No item matches "${query}".`), components: [[{ kind: "button", id: cid("s"), label: "Search again", emoji: "🔎" }]] };
  }
  if (found.kind === "ambiguous") return itemPicker(env, query, qty);
  const item = found.item;
  const ctx = await env.market.context(env.now());
  const { quote, view } = await env.market.quote(ctx, item.id, qty);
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
  if (listings || view.history.samples)
    fields.push({
      name: `Last ${env.market.historyDays} days`,
      value: view.history.samples
        ? dots(`${g(view.history.low!)} to ${g(view.history.high!)}`, `${view.history.samples} observations`, confidence(view.confidence))
        : "No history yet.",
    });
  if (quote.fills.length > 1) fields.push({ name: "What you'd buy", value: clip(quote.fills.map((f) => `${f.quantity} × ${g(f.unitPrice)}`).join(" · ")) });
  // With live sources and no stored listings, the first line already says what is missing.
  const warnings: string[] = [];
  if (!(ctx.freshness.actionable || (!listings && env.market.liveProviders.length))) warnings.push(`⚠️ ${ctx.freshness.explanation}`);
  if (env.market.liveProviders.length) {
    const sel = await env.market.observeItem(ctx, item.id);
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
  }
  return {
    ephemeral: true,
    embeds: [
      {
        title: `💰 ${qty} × ${item.name}`,
        description: [...lines, ...warnings].join("\n"),
        color: ctx.freshness.actionable ? COLORS.info : COLORS.warn,
        fields,
        footer: `Item ${item.id} · ${marketFooter(ctx, u.preferences.timezone)}`,
      },
    ],
    components: [
      [
        { kind: "button", id: cid("pr", item.id, qty), label: "Refresh", emoji: "🔄" },
        { kind: "button", id: cid("pq", item.id, qty), label: "Quantity", emoji: "🔢" },
        { kind: "button", id: cid("b", item.id, qty, quote.averageUnitPrice ?? quote.lowestUnitPrice ?? undefined), label: "I bought it", emoji: "🛒", style: "success" },
        { kind: "button", id: cid("s"), label: "Search", emoji: "🔎" },
      ],
    ],
  };
}

async function market(env: CommandEnv, u: UserCtx): Promise<Reply> {
  const ctx = await env.market.context(env.now());
  const lookup = await env.market.lookup(ctx);
  const movers = lookup.infos
    .map((i) => {
      const v = viewItemMarket(lookup.book(i.id), lookup.history(i.id));
      if (v.typicalPrice === null || v.currentLowest === null || v.history.samples < 3) return null;
      return { name: i.name, now: v.currentLowest, typical: v.typicalPrice, change: (v.currentLowest - v.typicalPrice) / v.typicalPrice };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change))
    .slice(0, 5);
  const missing = ctx.snapshot ? await findMissingHours(env.db, ctx.market.id, new Date(ctx.now.getTime() - 24 * 3600_000), ctx.now, env.market.ignoredProviders) : [];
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
          { name: "Providers", value: await providerLines(env, ctx.now) },
        ],
        footer: `${ctx.market.namespace} house ${ctx.market.houseId} · ${marketFooter(ctx, u.preferences.timezone)}`,
      },
    ],
  };
}

async function engineInputs(env: CommandEnv, u: UserCtx, ctx: MarketContext) {
  const lookup = await env.market.lookup(ctx);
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
  const ctx = await env.market.context(env.now());
  const { dealInputs, cash, lookup } = await engineInputs(env, u, ctx);
  const caps = planCaps(cash, u.settings, money(inv, "budget"));
  const result = findDeals({ inputs: dealInputs, settings: u.settings, budget: Math.min(caps.budget, caps.positionCap || caps.budget), freshness: ctx.freshness, limit: 5 });
  const perDeal = Math.min(caps.budget, caps.positionCap || caps.budget);
  const total = result.deals.reduce((n, d) => n + d.expectedProfit, 0);
  const embed: Embed = {
    title: result.deals.length ? `💰 ${result.deals.length} deal${result.deals.length === 1 ? "" : "s"} · ${signed(total)} est. profit` : "💰 Deals",
    description: result.actionable
      ? [
          result.deals.length ? `Up to **${g(perDeal)}** each, from **${g(caps.budget)}** to spend (${g(caps.reserve)} kept in reserve).` : result.explanation,
          result.deals.length ? "Profit is after the AH cut; sell times are estimates." : "",
        ].filter(Boolean).join("\n")
      : `⚠️ ${result.explanation}`,
    color: result.actionable ? (result.deals.length ? COLORS.ok : COLORS.info) : COLORS.warn,
    fields: result.deals.map((d, i) => ({
      name: `${i + 1}. ${d.itemName}`,
      value: clip(
        [
          `📈 **${signed(d.expectedProfit)}** (${roi(d.roiBps)}) · ${confidence(d.confidence)}`,
          `🛒 Buy **${d.buyQuantity}** at ≤ **${g(d.maxUnitPrice)}** each (${gs(d.totalCost)} total)`,
          d.kind === "vendor"
            ? `🏪 Sell to a vendor at ${g(d.targetUnitPrice)} each`
            : `🏷️ List at **${g(d.targetUnitPrice)}** each · sells in ${sellTime(d.expectedDays)}`,
        ].join("\n"),
      ),
    })),
    footer: marketFooter(ctx, u.preferences.timezone),
  };
  const credit = creditsField(referenceCredits(lookup.referenceSources));
  if (credit) embed.fields = [...(embed.fields ?? []), credit];
  const budgetArg = money(inv, "budget");
  const components: Reply["components"] = [];
  if (result.deals.length)
    components.push([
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
  components.push([
    { kind: "button", id: cid("dr", budgetArg), label: "Refresh", emoji: "🔄" },
    { kind: "button", id: cid("dB"), label: "Change budget", emoji: "💰" },
    { kind: "button", id: cid("m", "menu"), label: "Menu", emoji: "🧭" },
  ]);
  return withDashboard(env, { ephemeral: true, embeds: [embed], components });
}

async function craftOpportunities(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const ctx = await env.market.context(env.now());
  const { lookup, unlisted } = await engineInputs(env, u, ctx);
  const recipes = await getRecipes(env.db);
  const result = findCraftOpportunities({
    recipes,
    character: { professions: u.character.professions, knownRecipeIds: u.character.knownRecipeIds },
    holdings: unlisted,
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
        description: result.actionable ? `${result.explanation}\n✅ recipe you know · ❔ you can learn it (not confirmed)` : `⚠️ ${result.explanation}`,
        color: result.actionable ? COLORS.info : COLORS.warn,
        fields: result.opportunities.map((o, i) => ({
          name: `${i + 1}. ${o.crafts > 1 ? `${o.crafts}× ` : ""}${o.recipeName}`,
          value: clip(
            [
              `📈 **${signed(o.expectedProfit ?? 0)}** (${roi(o.roiBps)}) · ${confidence(o.confidence)}`,
              `${o.status === "known" ? "✅" : "❔"} ${o.profession} ${o.skillRequired} · makes ${o.outputQuantity}${o.outputName !== o.recipeName ? ` ${o.outputName}` : ""}`,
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
  const credit = creditsField(referenceCredits(lookup.referenceSources));
  if (credit) reply.embeds[0]!.fields = [...(reply.embeds[0]!.fields ?? []), credit];
  return reply;
}

async function invest(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const ctx = await env.market.context(env.now());
  const { lookup, dealInputs, unlisted, cash } = await engineInputs(env, u, ctx);
  const caps = planCaps(cash, u.settings, money(inv, "budget"));
  const dealResult = findDeals({ inputs: dealInputs, settings: u.settings, budget: caps.budget, freshness: ctx.freshness, limit: 25 });
  const craftResult = findCraftOpportunities({
    recipes: await getRecipes(env.db),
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
  });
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
  return {
    ephemeral: true,
    embeds: [
      {
        title: `🛒 Bought ${quantity} × ${item.name}`,
        description: `**${g(quantity * unitPrice)}** total (${g(unitPrice)} each)\n${await positionLine(env, u, item.id)}${duplicateNote(r)}`,
        footer: `Transaction #${r.transaction.id} · /undo reverses it`,
        color: COLORS.ok,
      },
    ],
  };
}

async function craftRecord(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const recipe = await recipeOrExplain(env, reqStr(inv, "recipe"));
  const crafts = int(inv, "crafts") ?? 1;
  const r = await env.ledger.craft(u.userId, { recipeId: recipe.id, crafts, outputQuantity: int(inv, "output") }, writeMeta(inv));
  const items = new Map((await getItems(env.db, r.transaction.effects.items.map((i) => i.itemId))).map((i) => [i.id, i.name]));
  const consumed = r.transaction.effects.items.filter((i) => i.quantity < 0).map((i) => `${-i.quantity} ${items.get(i.itemId) ?? i.itemId}`);
  const made = r.transaction.effects.items.find((i) => i.quantity > 0)!;
  return {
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
  };
}

async function list(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const item = await itemOrExplain(env, reqStr(inv, "item"));
  const quantity = reqInt(inv, "quantity");
  const unitPrice = reqMoney(inv, "price");
  const deposit = money(inv, "deposit") ?? 0;
  const r = await env.ledger.list(u.userId, { itemId: item.id, quantity, unitPrice, deposit }, writeMeta(inv));
  const listingId = r.transaction.effects.listings[0]?.listingId;
  const gross = quantity * unitPrice;
  return {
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
  };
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
  return {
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
  };
}

async function portfolio(env: CommandEnv, inv: Invocation): Promise<Reply> {
  const view = await getPortfolioView(env, inv.caller.discordUserId);
  const p = view.portfolio;
  const active = view.listings.filter((l) => l.status === "active");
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
    components: portfolioComponents(p.positions, active),
  });
}

function portfolioComponents(
  positions: { itemId: number; name: string; quantity: number; listedQuantity: number }[],
  active: { itemId: number; quantity: number; unitPriceCopper: number }[],
): Reply["components"] {
  const rows: NonNullable<Reply["components"]> = [];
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
    { kind: "button", id: cid("po"), label: "Refresh", emoji: "🔄" },
    { kind: "button", id: cid("m", "profit"), label: "Profit", emoji: "📈" },
    { kind: "button", id: cid("m", "menu"), label: "Menu", emoji: "🧭" },
  ]);
  return rows;
}

function menu(): Reply {
  return {
    ephemeral: true,
    embeds: [
      {
        title: "🧭 Forever Gold Ledger",
        description: "What do you want to do?\n🔎 **Search** an item's price · 💰 **Deals** to flip now · 🔨 **Crafts** worth making · 🧭 **Plan** for your gold · 📒 **Portfolio** and 📈 **Profit** for what you hold and made.",
        color: COLORS.info,
      },
    ],
    components: [
      [
        { kind: "button", id: cid("s"), label: "Search", emoji: "🔎", style: "primary" },
        { kind: "button", id: cid("m", "deals"), label: "Deals", emoji: "💰", style: "success" },
        { kind: "button", id: cid("m", "craft", "opportunities"), label: "Crafts", emoji: "🔨" },
        { kind: "button", id: cid("m", "invest"), label: "Plan", emoji: "🧭" },
      ],
      [
        { kind: "button", id: cid("m", "portfolio"), label: "Portfolio", emoji: "📒" },
        { kind: "button", id: cid("m", "profit"), label: "Profit", emoji: "📈" },
        { kind: "button", id: cid("m", "market"), label: "Market", emoji: "📊" },
        { kind: "button", id: cid("m", "settings", "view"), label: "Settings", emoji: "⚙️" },
      ],
    ],
  };
}

async function profit(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const days = int(inv, "days") ?? 7;
  const now = env.now();
  const r = await env.ledger.profit(u.userId, { since: new Date(now.getTime() - days * 86_400_000), timeZone: u.preferences.timezone });
  const p = await env.ledger.portfolio(u.userId);
  return {
    ephemeral: true,
    embeds: [
      {
        title: `${r.total.pnl >= 0 ? "📈" : "📉"} Profit, last ${days} day${days === 1 ? "" : "s"}: ${r.total.pnl > 0 ? "+" : ""}${g(r.total.pnl)}`,
        description: [
          dots(`${r.total.sales} sale${r.total.sales === 1 ? "" : "s"}`, `proceeds ${g(r.total.proceeds)}`, `cost ${g(r.total.cost)}`, `expenses ${g(r.total.expenses)}`),
          `All-time: **${g(p.realized.pnl)}**. Unsold items aren't counted.`,
        ].join("\n"),
        color: r.total.pnl >= 0 ? COLORS.ok : COLORS.warn,
        fields: r.days.length ? [{ name: "By day", value: clip(dayBars(r.days.slice(-14))) }] : [],
        footer: `Days in ${u.preferences.timezone}`,
      },
    ],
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
function dayBars(days: { day: string; pnl: number; sales: number }[]): string {
  const max = Math.max(1, ...days.map((d) => Math.abs(d.pnl)));
  return days
    .map((d) => {
      const n = d.pnl === 0 ? 0 : Math.max(1, Math.round((Math.abs(d.pnl) / max) * 8));
      const bar = (d.pnl >= 0 ? "🟩" : "🟥").repeat(n) || "▫️";
      return `\`${d.day.slice(5)}\` ${bar} ${d.pnl > 0 ? "+" : ""}${g(d.pnl)} (${d.sales})`;
    })
    .join("\n");
}

function settingsEmbed(u: UserCtx, cash: number, recipes: RecipeInfo[]): Embed {
  const p = u.preferences;
  const known = recipes.filter((r) => u.character.knownRecipeIds.includes(r.id)).map((r) => r.name);
  return {
    title: "⚙️ Settings",
    color: COLORS.info,
    fields: [
      { name: "Character", value: `${u.character.name}, level ${u.character.level} ${u.character.className}`, inline: true },
      { name: "Professions", value: Object.entries(u.character.professions).map(([k, v]) => `${k} ${v}`).join("\n") || "none", inline: true },
      { name: "Cash (tracked)", value: g(cash), inline: true },
      { name: "Market", value: `${p.region.toUpperCase()} ${p.ruleset} ${p.faction}`, inline: true },
      { name: "Time zone", value: p.timezone, inline: true },
      {
        name: "Trading rules",
        value: [
          `🛡️ Reserve ${pct(p.reserveBps)} of cash`,
          `📦 Max ${pct(p.positionCapBps)} in one item`,
          `🎯 Target return ${pct(p.targetRoiBps)}`,
          `🏛️ AH cut ${pct(p.ahCutBps)} · expense allowance ${pct(p.expenseAllowanceBps)}`,
          `🔨 Crafting budget: ${p.craftBudgetCopper === null ? "share of plan" : g(p.craftBudgetCopper)}`,
        ].join("\n"),
      },
      { name: "Known recipes", value: clip(known.join(", ") || "None confirmed. Use /settings learn.") },
    ],
  };
}

async function settings(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const sub = inv.subcommand ?? "view";
  const recipes = await getRecipes(env.db);
  if (sub === "cash") {
    const amount = reqMoney(inv, "amount");
    const r = await env.ledger.setCash(u.userId, amount, writeMeta(inv));
    return {
      ephemeral: true,
      embeds: [{ title: "Cash updated", description: `Tracked cash is now ${g(amount)} (adjustment ${g(r.transaction.cashDeltaCopper)}, recorded as #${r.transaction.id}; /undo reverses it).${duplicateNote(r)}`, color: COLORS.ok }],
    };
  }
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
  const account = await env.ledger.account(u.userId);
  return { ephemeral: true, embeds: [settingsEmbed(u, account.cashCopper, recipes)] };
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

export async function execute(env: CommandEnv, inv: Invocation): Promise<Reply> {
  const spec = findCommand(inv.name);
  if (!spec) return errorReply(`Unknown command /${inv.name}`);
  const auth = authorize(env, inv.caller);
  if (!auth.ok) return errorReply(auth.reason);
  try {
    if (inv.name === "ping") return await ping(env);
    if (inv.name === "menu") return menu();
    if (inv.name === "search") return { ephemeral: true, embeds: [], modal: searchForm() };
    const u = await userCtx(env, inv.caller);
    switch (inv.name) {
      case "price":
        return await price(env, inv, u);
      case "market":
        return await market(env, u);
      case "deals":
        return await deals(env, inv, u);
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
export async function autocomplete(env: CommandEnv, kind: "item" | "recipe", query: string): Promise<{ name: string; value: string }[]> {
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

