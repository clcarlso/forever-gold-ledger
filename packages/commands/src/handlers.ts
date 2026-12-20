import { MoneyError, formatAge, formatLocal, isValidTimeZone, parseMoney } from "@fgl/core";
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
import { CharacterNotFoundError, countSnapshots, findMissingHours, getItems, getRecipes, policyFor, resolveItem, searchItems, type CharacterSnapshot, type CharacterSource, type ItemRow, type MarketContext, type MarketService, type ProviderId, type ProviderPolicy } from "@fgl/market";
import { findCommand } from "./spec";
import { getPortfolioView } from "./dashboard";
import { COLORS, clip, errorReply, g, marketFooter, pct, type Embed, type EmbedField, type Reply } from "./render";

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
  /** Blizzard character profiles for /settings character (needs a Blizzard client). */
  characters?: CharacterSource;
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
  return rows.length ? rows.map((r) => `${r.ok ? "✅" : "⚠️"} ${r.label} (${r.mode}): ${r.detail}`).join("\n") : "None configured";
}

async function ping(env: CommandEnv): Promise<Reply> {
  const ctx = await env.market.context(env.now());
  const snapshots = await countSnapshots(env.db, ctx.market.id, env.market.ignoredProviders);
  return {
    ephemeral: true,
    embeds: [
      {
        title: "Pong",
        color: ctx.freshness.actionable ? COLORS.ok : COLORS.warn,
        fields: [
          { name: "Database", value: `OK (${snapshots} snapshot(s) stored)`, inline: true },
          { name: "Providers", value: await providerLines(env, ctx.now) },
          { name: "Market data", value: `${ctx.freshness.status}. ${ctx.freshness.explanation}` },
        ],
        footer: marketFooter(ctx, "America/Chicago"),
      },
    ],
  };
}

async function price(env: CommandEnv, inv: Invocation, u: UserCtx): Promise<Reply> {
  const item = await itemOrExplain(env, reqStr(inv, "item"));
  const qty = int(inv, "quantity") ?? 1;
  if (qty <= 0) throw new UserError("quantity must be at least 1");
  const ctx = await env.market.context(env.now());
  const { quote, view } = await env.market.quote(ctx, item.id, qty);
  // Without stored listings there is no book to walk: say so instead of showing an empty book.
  const listings = ctx.snapshot !== null;
  const fields: EmbedField[] = [
    { name: "Item", value: `${item.name} (ID ${item.id})`, inline: true },
    ...(listings
      ? []
      : [{ name: `Cost for ${qty}`, value: "Needs every auction listing (a Blizzard snapshot). The live lowest and typical prices are under Sources.", inline: false }]),
  ];
  if (listings) fields.push(
    {
      name: `Cost for ${qty}`,
      value:
        quote.filled === 0
          ? "Nothing listed with a buyout."
          : quote.shortfall > 0
            ? `Only ${quote.filled} available: ${g(quote.totalCost)} total. The other ${quote.shortfall} are not priced.`
            : `${g(quote.totalCost)} total (avg ${g(quote.averageUnitPrice!)}, last unit ${g(quote.marginalUnitPrice!)})`,
      inline: true,
    },
    { name: "Lowest buyout", value: quote.lowestUnitPrice !== null ? g(quote.lowestUnitPrice) : "none", inline: true },
    { name: "Listed supply", value: `${quote.availableQuantity} units in ${quote.listingCount} listing(s)`, inline: true },
  );
  if (listings || view.history.samples)
    fields.push({
      name: `History (${env.market.historyDays}d)`,
      value: view.history.samples
        ? `median ${g(view.history.median!)}, range ${g(view.history.low!)}–${g(view.history.high!)}, ${view.history.samples} observations (${view.confidence} confidence)`
        : "No history yet (inconclusive).",
    });
  if (quote.fills.length > 1) fields.push({ name: "Book walk", value: clip(quote.fills.map((f) => `${f.quantity} × ${g(f.unitPrice)}`).join("\n")), inline: false });
  // With live sources and no stored listings, the Cost field already says what is missing.
  let description = ctx.freshness.actionable || (!listings && env.market.liveProviders.length) ? undefined : `⚠ ${ctx.freshness.explanation}`;
  if (env.market.liveProviders.length) {
    const sel = await env.market.observeItem(ctx, item.id);
    const lines = sel.assessed.map((a) => {
      const o = a.observation;
      const label = policyFor(o.provider as ProviderId).label;
      const parts = [o.minUnitPrice !== null ? `lowest ${g(o.minUnitPrice)}${o.quantity !== null ? ` (${o.quantity} listed)` : ""}` : null, o.typicalPrice !== null ? `typical ${g(o.typicalPrice)}` : null, o.soldPerDay !== null ? `~${Math.round(o.soldPerDay).toLocaleString("en-US")}/day sold (est.)` : null].filter(Boolean);
      const name = o.itemUrl ? ` ([${item.name}](${o.itemUrl}))` : "";
      return `${sel.chosen === a ? "▶ " : ""}${label}${name}: ${parts.join(", ") || "no price"}; ${formatAge(a.ageMs)} old${a.stale ? " (stale)" : ""}`;
    });
    if (sel.errors.length) lines.push(...sel.errors.map((e) => `⚠ ${e}`));
    fields.push({ name: "Sources", value: clip(lines.join("\n") || "No source has this item.") });
    const cc = sel.crossCheck;
    fields.push({
      name: "Cross-check",
      value:
        cc.lineages >= 2
          ? `${cc.lineages} independent sources; typical price consensus ${g(cc.consensus!)}, spread ${((cc.spread ?? 0) * 100).toFixed(0)}%${cc.agrees ? " (they agree)" : " (they disagree; treat with care)"}. ${sel.reason}`.trim()
          : `${sel.reason} ${cc.notes.join(" ")}`.trim(),
    });
    const chosen = sel.chosen?.observation;
    if (chosen && !chosen.book && ctx.snapshot && chosen.observedAt > ctx.snapshot.observedAt && chosen.minUnitPrice !== null) {
      description = `${description ? `${description}\n` : ""}A fresher lowest price (${g(chosen.minUnitPrice)}) is shown under Sources; the cost above walks the last stored order book.`;
    }
    const credit = creditsField(sel.observations.map((o) => o.attribution));
    if (credit) fields.push(credit);
  }
  return {
    ephemeral: true,
    embeds: [
      {
        title: `Quote: ${qty} × ${item.name}`,
        description,
        color: ctx.freshness.actionable ? COLORS.info : COLORS.warn,
        fields,
        footer: marketFooter(ctx, u.preferences.timezone),
      },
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
        title: `Market: ${ctx.market.label}`,
        description: ctx.freshness.explanation,
        color: ctx.freshness.actionable ? COLORS.info : COLORS.warn,
        fields: [
          { name: "House", value: `${ctx.market.namespace}, house ${ctx.market.houseId}`, inline: true },
          { name: "Listings in snapshot", value: String(ctx.snapshot?.listingCount ?? 0), inline: true },
          {
            name: "Top movers vs. typical price",
            value: movers.length ? movers.map((m) => `${m.name}: ${g(m.now)} vs ${g(m.typical)} (${m.change >= 0 ? "+" : ""}${(m.change * 100).toFixed(0)}%)`).join("\n") : "Not enough history.",
          },
          { name: "Data gaps (24h)", value: missing.length ? `${missing.length} hour(s) with no snapshot` : "None" },
          { name: "Providers", value: await providerLines(env, ctx.now) },
        ],
        footer: marketFooter(ctx, u.preferences.timezone),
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
  const embed: Embed = {
    title: `Deals within ${g(caps.budget)}`,
    description: `${result.explanation}${result.actionable ? `\nReserve kept: ${g(caps.reserve)}. Per-position cap: ${g(caps.positionCap)}.` : ""}`,
    color: result.actionable ? (result.deals.length ? COLORS.ok : COLORS.info) : COLORS.warn,
    fields: result.deals.map((d, i) => ({
      name: `${i + 1}. ${d.kind === "vendor" ? "Vendor flip" : "Flip"}: ${d.buyQuantity} × ${d.itemName}`,
      value: clip(
        [
          `Buy at or below **${g(d.maxUnitPrice)}** each: ${g(d.totalCost)} total (avg ${g(d.averageUnitCost)})`,
          d.kind === "vendor" ? `Sell to a vendor at ${g(d.targetUnitPrice)} each` : `List at ${g(d.targetUnitPrice)} each; after the AH cut and allowance: ${g(d.expectedNetProceeds - d.expenseAllowance)}`,
          `Est. profit ${g(d.expectedProfit)} (${pct(d.roiBps)}), ~${d.expectedDays < 1 ? "under a day" : `${d.expectedDays.toFixed(1)} days`} to sell (heuristic), ${d.confidence} confidence`,
        ].join("\n"),
      ),
    })),
    footer: marketFooter(ctx, u.preferences.timezone),
  };
  const credit = creditsField(referenceCredits(lookup.referenceSources));
  if (credit) embed.fields = [...(embed.fields ?? []), credit];
  return withDashboard(env, { ephemeral: true, embeds: [embed] });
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
        title: "Craft opportunities",
        description: result.explanation,
        color: result.actionable ? COLORS.info : COLORS.warn,
        fields: result.opportunities.map((o, i) => ({
          name: `${i + 1}. ${o.crafts}× ${o.recipeName} (${o.profession} ${o.skillRequired}${o.status === "known" ? ", known" : ", eligible: not confirmed learned"})`,
          value: clip(
            [
              `Makes ${o.outputQuantity} ${o.outputName}; list at ${o.targetUnitPrice !== null ? g(o.targetUnitPrice) : "?"} each`,
              `Materials: ${o.materials.map((m) => `${m.needed} ${m.itemName}${m.fromStock ? ` (${m.fromStock} owned)` : ""}${m.source === "vendor" ? " [vendor]" : ""}`).join(", ")}`,
              `Cash to buy: ${g(o.cashOutlay)}${o.stockOpportunityCost ? `; owned materials valued at ${g(o.stockOpportunityCost)}` : ""}`,
              `Est. profit ${g(o.expectedProfit ?? 0)} (${pct(o.roiBps)}); ${o.competition.units} competing unit(s) listed; ${o.confidence} confidence`,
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
        title: `Investment plan: ${g(plan.budget)} to invest`,
        description: [plan.explanation, defaultCash ? `Your tracked cash is still the default ${g(plan.cash)} starting amount. Set your real gold with /settings cash.` : null].filter(Boolean).join("\n"),
        color: plan.actionable ? (plan.noTrade ? COLORS.info : COLORS.ok) : COLORS.warn,
        fields: [
          {
            name: "Budget",
            value: `${g(plan.budget)} of ${g(plan.cash)} tracked cash (${g(plan.reserve)} always kept in reserve${plan.budget < plan.cash - plan.reserve ? `; ${g(plan.cash - plan.reserve - plan.budget)} more available` : ""})`,
          },
          { name: "Most per position", value: g(plan.positionCap), inline: true },
          {
            name: "Bucket limits",
            value: `Crafting ${g(plan.bucketCaps.crafting)} · Liquid materials ${g(plan.bucketCaps["liquid-materials"])} · Consumables ${g(plan.bucketCaps.consumables)} · Flips ${g(plan.bucketCaps.flips)}`,
          },
          ...plan.allocations.map((a, i) => ({
            name: `${i + 1}. ${a.label}`,
            value: clip(`${a.bucket}: ${g(a.capital)} → est. profit ${g(a.expectedProfit)}\n${a.reason}`),
          })),
          { name: "Totals", value: `Allocated ${g(plan.allocated)}, unallocated ${g(plan.unallocated)}, est. profit ${g(plan.expectedProfit)} if everything sells (not guaranteed).` },
          ...[creditsField(referenceCredits(lookup.referenceSources))].filter((f): f is EmbedField => f !== null),
        ],
        footer: marketFooter(ctx, u.preferences.timezone),
      },
    ],
  });
}

async function positionLine(env: CommandEnv, u: UserCtx, itemId: number): Promise<string> {
  const pos = (await env.ledger.positions(u.userId)).find((p) => p.itemId === itemId);
  const account = await env.ledger.account(u.userId);
  return `Now holding ${pos?.quantity ?? 0}${pos ? ` (avg cost ${g(Math.floor(pos.totalCostCopper / pos.quantity))})` : ""}. Cash: ${g(account.cashCopper)}.`;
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
        title: `Recorded purchase #${r.transaction.id}`,
        description: `Bought ${quantity} × ${item.name} at ${g(unitPrice)} = ${g(quantity * unitPrice)}.\n${await positionLine(env, u, item.id)}${duplicateNote(r)}`,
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
        title: `Recorded craft #${r.transaction.id}`,
        description: `${crafts}× ${recipe.name}: used ${consumed.join(", ")}; made ${made.quantity} ${items.get(made.itemId)} with a cost basis of ${g(made.cost)} (${g(Math.floor(made.cost / made.quantity))} each).${duplicateNote(r)}`,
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
        title: `Recorded listing #${listingId}`,
        description: `Listed ${quantity} × ${item.name} at ${g(unitPrice)} each${deposit ? ` (deposit ${g(deposit)})` : ""}. If it all sells: ${g(gross)} gross, about ${g(gross - ahCut(gross, u.settings.ahCutBps))} after the AH cut. This is not a sale; record it with /sell when it sells.${duplicateNote(r)}`,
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
        title: `Listing #${inv.options.listing} ${reason}`,
        description: `The items are back in your inventory. Deposit lost: ${g(r.transaction.effects.realizedExpenses)} (counted as an expense).${duplicateNote(r)}`,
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
        title: `Recorded sale #${t.id}`,
        description: [
          `Sold ${quantity} × ${item.name} at ${g(unitPrice)}: gross ${g(t.grossCopper!)}, AH fee ${g(t.feeCopper!)}, net ${g(e.realizedProceeds)}${refund ? `, deposit returned ${g(refund)}` : ""}.`,
          `Cost of units sold ${g(e.realizedCost)} → realized profit ${g(t.realizedPnlDeltaCopper)}.`,
          await positionLine(env, u, item.id),
        ].join("\n") + duplicateNote(r),
        color: COLORS.ok,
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
        title: "Portfolio",
        color: view.reconciliation.ok ? COLORS.info : COLORS.error,
        description: view.reconciliation.ok ? undefined : `⚠ Ledger check failed: ${view.reconciliation.issues.join("; ")}`,
        fields: [
          { name: "Cash", value: g(p.cash), inline: true },
          { name: "Deposits held", value: g(p.depositsHeld), inline: true },
          { name: "Inventory cost basis", value: g(p.costBasis), inline: true },
          {
            name: "Realized (booked)",
            value: `Proceeds ${g(p.realized.proceeds)} − cost of goods ${g(p.realized.costOfGoodsSold)} − expenses ${g(p.realized.expenses)} = **${g(p.realized.pnl)}**`,
          },
          {
            name: "Projected (not profit until sold)",
            value: `Inventory ≈ ${g(p.projected.inventoryValue)} after fees; unrealized ${g(p.projected.unrealizedPnl)}; net liquidation ≈ ${g(p.projected.netLiquidationValue)}. Valued from market data ${view.market.freshness.ageMs !== null ? `${formatAge(view.market.freshness.ageMs)} old` : "(none)"}.`,
          },
          {
            name: "Positions",
            value: p.positions.length
              ? clip(
                  p.positions
                    .map((x) => `${x.name}: ${x.quantity}${x.listedQuantity ? ` (${x.listedQuantity} listed)` : ""} @ ${g(x.averageCost)} avg${x.projectedValue !== null ? `, worth ≈ ${g(x.projectedValue)}` : ""}`)
                    .join("\n"),
                )
              : "None",
          },
          {
            name: "Active listings",
            value: active.length ? clip(active.map((l) => `#${l.id} ${l.quantity}/${l.originalQuantity} ${l.name} at ${g(l.unitPriceCopper)}`).join("\n")) : "None",
          },
          ...[creditsField(view.credits)].filter((f): f is EmbedField => f !== null),
        ],
        footer: `${view.market.label} · ${view.market.source} · snapshot ${view.market.snapshotAt ?? "none"} (${view.market.freshness.status})`,
      },
    ],
  });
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
        title: `Realized profit, last ${days} day(s)`,
        description: `**${g(r.total.pnl)}** from ${r.total.sales} sale(s): proceeds ${g(r.total.proceeds)} − cost ${g(r.total.cost)} − expenses ${g(r.total.expenses)}.\nAll-time realized: ${g(p.realized.pnl)}. Unsold inventory is not counted.`,
        color: COLORS.info,
        fields: r.days.slice(-14).map((d) => ({ name: d.day, value: `${g(d.pnl)} (${d.sales} sale(s))`, inline: true })),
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
        title: `Undid transaction #${r.transaction.reversesId}`,
        description: `Recorded correction #${r.transaction.id}. Cash and inventory are back to how they were; the original stays in your history.${duplicateNote(r)}`,
        color: COLORS.ok,
      },
    ],
  };
}

function settingsEmbed(u: UserCtx, cash: number, recipes: RecipeInfo[], market?: { faction: string; ruleset: string; label: string }): Embed {
  const p = u.preferences;
  const mismatch = market ? marketMismatch(u.character, market) : null;
  const known = recipes.filter((r) => u.character.knownRecipeIds.includes(r.id)).map((r) => r.name);
  return {
    title: "Settings",
    color: COLORS.info,
    fields: [
      { name: "Market", value: `${p.region.toUpperCase()} ${p.ruleset} ${p.faction}`, inline: true },
      { name: "Time zone", value: p.timezone, inline: true },
      { name: "Cash (tracked)", value: g(cash), inline: true },
      {
        name: "Character",
        value: `${u.character.name}, level ${u.character.level} ${[u.character.race, u.character.className].filter(Boolean).join(" ")}${
          u.character.syncedAt ? `\nFrom Blizzard, updated ${formatLocal(u.character.syncedAt, p.timezone)}` : "\nEntered by hand. Load it from Blizzard with /settings character."
        }`,
        inline: true,
      },
      { name: "Professions", value: Object.entries(u.character.professions).map(([k, v]) => `${k} ${v}`).join(", ") || "none", inline: true },
      {
        name: "Trading rules",
        value: `Reserve ${pct(p.reserveBps)} · position cap ${pct(p.positionCapBps)} · target ROI ${pct(p.targetRoiBps)} · AH cut ${pct(p.ahCutBps)} · expense allowance ${pct(p.expenseAllowanceBps)} · crafting budget ${p.craftBudgetCopper === null ? "share of plan" : g(p.craftBudgetCopper)}`,
      },
      { name: "Known recipes", value: clip(known.join(", ") || "None confirmed. Use /settings character or /settings learn.") },
      ...(mismatch ? [{ name: "⚠ Different auction house", value: mismatch }] : []),
    ],
  };
}

/** Why a synced character does not trade on the market the bot prices, or null. */
export function marketMismatch(character: { faction: string | null; ruleset: string | null; name: string }, market: { faction: string; ruleset: string; label: string }): string | null {
  const parts: string[] = [];
  if (character.faction && character.faction !== market.faction) parts.push(character.faction === "alliance" ? "Alliance" : "Horde");
  if (character.ruleset && character.ruleset !== market.ruleset) parts.push(character.ruleset === "pvp" ? "PvP" : character.ruleset);
  if (!parts.length) return null;
  return `${character.name} is ${parts.join(" ")}, but prices, deals and plans are for ${market.label}. Their auction house is a different one.`;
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
  if (sub === "character") {
    if (!env.characters) throw new UserError("Loading a character needs the Blizzard client (BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET in .env).");
    let c: CharacterSnapshot;
    try {
      c = await env.characters.fetchCharacter(reqStr(inv, "name"));
    } catch (err) {
      if (err instanceof CharacterNotFoundError) throw new UserError(err.message);
      throw err;
    }
    u.character = await applyCharacter(env, u.userId, c);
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
  return { ephemeral: true, embeds: [settingsEmbed(u, account.cashCopper, recipes, env.market.descriptor)] };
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

