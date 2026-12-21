import { eq } from "drizzle-orm";
import { marketByKey, NORMAL_HORDE_US, type MarketDescriptor } from "@fgl/core";
import { jobRuns, userPreferences, type Db } from "@fgl/db";
import {
  assessFreshness,
  DEFAULT_STALE_AFTER_MS,
  quoteBuy,
  economyReport,
  FCI_BASKET,
  summarizeSales,
  viewItemMarket,
  type EconomyReport,
  type BookLevel,
  type Freshness,
  type BacktestSeries,
  type MarketReference,
  type ItemInfo,
  type MarketLookup,
  type PricePoint,
  type Quote,
  type SalesSummary,
} from "@fgl/engine";
import { FixtureAdapter } from "./fixture";
import { getSalesPoints, getSalesPointsForItems } from "./sales";
import { ingestAggregates, ingestSnapshot, upsertCatalog, type IngestResult } from "./ingest";
import {
  ensureMarket,
  getBook,
  previousSnapshot,
  getBooks,
  getBacktestHistory,
  getHistory,
  getItems,
  latestSnapshot,
  marketIdentity,
  toItemInfo,
  type ItemRow,
  type MarketRow,
  type SnapshotRow,
} from "./repository";
import type { MarketAdapter, ProviderHealth } from "./types";
import { ReliabilityTracker, selectObservation, type ItemObservation, type Selection } from "./observation";
import { PROVIDER_POLICIES, policyFor, type ProviderId, type ProviderPolicy } from "./providers/policy";
import { RateLimitedError, type LiveMarket, type LiveProvider } from "./providers/live";

/** Shown when no snapshot provider is configured (MARKET_PROVIDER=none). */
export const NO_LISTINGS_EXPLANATION =
  "No auction listings are stored: prices come from the live sources only (lowest and typical price per item). A cost for a quantity, deals, crafting and investing need every listing, which only a Blizzard snapshot provides (MARKET_PROVIDER=blizzard).";

export const SOURCE_LABELS: Record<string, string> = {
  none: "Live sources only",
  fixture: "Fixture data (illustrative, not live)",
  blizzard: "Blizzard Battle.net API",
  "forever-ah": "Forever AH",
};

/** What each live provider's "typical price" is, for explanations (they are not all medians). */
export const TYPICAL_PRICE_KIND: Record<string, string> = {
  ahledger: "7-day median",
  ahprice: "true value estimate",
  "umbral-market": "market price",
  "auctionhouse-fyi": "market value",
};
export const typicalLabel = (provider: string): string => `${policyFor(provider as ProviderId).label} ${TYPICAL_PRICE_KIND[provider] ?? "typical price"}`;

export interface MarketContext {
  market: MarketRow;
  snapshot: SnapshotRow | null;
  freshness: Freshness;
  sourceLabel: string;
  health: ProviderHealth;
  now: Date;
}

export interface MarketServiceOptions {
  market?: MarketDescriptor;
  /** Snapshot provider: stored order books (Blizzard, fixture). */
  adapter?: MarketAdapter;
  /** Live providers queried on demand and never stored (AHledger, AHPrice, AuctionHouse.fyi). */
  liveProviders?: LiveProvider[];
  staleAfterMs?: number;
  historyDays?: number;
  /** Stored data from these providers is ignored (e.g. ["fixture"] once real sources are in use). */
  ignoreProviders?: string[];
}

/** Days of hourly history shown on /price charts (Blizzard's storage limit is 30). */
export const TREND_DAYS = 30;

/** Days of estimated sales behind the sales-per-day figure on /price. */
export const SALES_DAYS = 7;

/** Read side of the market: freshness, quotes, history, and lookups for the engine. */
export class MarketService {
  readonly descriptor: MarketDescriptor;
  readonly staleAfterMs: number;
  readonly historyDays: number;

  constructor(
    private readonly db: Db,
    private readonly opts: MarketServiceOptions = {},
  ) {
    this.descriptor = opts.market ?? NORMAL_HORDE_US;
    this.staleAfterMs = opts.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
    this.historyDays = opts.historyDays ?? 7;
  }

  private readonly others = new Map<string, MarketService>();

  /**
   * The same sources (Blizzard, live providers) for another auction house.
   * Each user picks a house in /settings; commands read it through this.
   */
  forMarket(market: MarketDescriptor): MarketService {
    if (market.key === this.descriptor.key) return this;
    let s = this.others.get(market.key);
    if (!s) {
      s = new MarketService(this.db, { ...this.opts, market });
      s.healthCache = null;
      this.others.set(market.key, s);
    }
    return s;
  }

  private healthCache: { at: number; value: ProviderHealth } | null = null;

  /** Provider health, cached for 5 minutes so commands do not call the provider every time. */
  async providerHealth(now: Date): Promise<ProviderHealth> {
    if (!this.opts.adapter) return { ok: false, detail: "No provider configured" };
    if (this.healthCache && now.getTime() - this.healthCache.at < 5 * 60_000 && now.getTime() >= this.healthCache.at) return this.healthCache.value;
    const value = await this.opts.adapter.health();
    this.healthCache = { at: now.getTime(), value };
    return value;
  }

  /** Providers whose stored rows are left out of every read. */
  get ignoredProviders(): string[] {
    return this.opts.ignoreProviders ?? [];
  }

  get adapter(): MarketAdapter | undefined {
    return this.opts.adapter;
  }

  async context(now: Date): Promise<MarketContext> {
    const market = await ensureMarket(this.db, this.descriptor);
    const snapshot = (await latestSnapshot(this.db, market.id, this.ignoredProviders)) ?? null;
    const health = await this.providerHealth(now);
    const freshness = assessFreshness({
      observedAt: snapshot?.observedAt ?? null,
      now,
      staleAfterMs: this.staleAfterMs,
      providerAvailable: health.ok,
      providerError: health.ok ? undefined : health.detail,
    });
    if (!snapshot && !this.opts.adapter) {
      freshness.status = "missing";
      freshness.explanation = NO_LISTINGS_EXPLANATION;
    }
    const provider = snapshot?.provider ?? this.opts.adapter?.provider ?? "none";
    return { market, snapshot, freshness, sourceLabel: SOURCE_LABELS[provider] ?? provider, health, now };
  }

  async book(ctx: MarketContext, itemId: number): Promise<BookLevel[]> {
    if (!ctx.snapshot) return [];
    return getBook(this.db, ctx.snapshot.id, itemId, ctx.market.key);
  }

  /**
   * The item's book from the previous full scan (within 3 hours of the latest),
   * or null when there is none. Used to count undercuts between scans.
   */
  async previousBook(ctx: MarketContext, itemId: number): Promise<BookLevel[] | null> {
    if (!ctx.snapshot) return null;
    const prev = await previousSnapshot(this.db, ctx.market.id, ctx.snapshot.observedAt, this.ignoredProviders);
    if (!prev || prev.provider !== ctx.snapshot.provider || ctx.snapshot.observedAt.getTime() - prev.observedAt.getTime() > 3 * 3600_000) return null;
    return getBook(this.db, prev.id, itemId, ctx.market.key);
  }

  async history(ctx: MarketContext, itemIds: number[]): Promise<Map<number, PricePoint[]>> {
    const until = ctx.snapshot ? new Date(ctx.snapshot.observedAt.getTime()) : ctx.now;
    const since = new Date(until.getTime() - this.historyDays * 86_400_000);
    return getHistory(this.db, ctx.market.id, itemIds, since, until, this.ignoredProviders);
  }

  /**
   * Hourly price points for one item over the last `days` (Blizzard data may be kept
   * 30 days), up to and including the newest snapshot, for charts and "cheap vs normal".
   */
  async trendHistory(ctx: MarketContext, itemId: number, days = TREND_DAYS): Promise<PricePoint[]> {
    const until = new Date((ctx.snapshot?.observedAt ?? ctx.now).getTime() + 1);
    const since = new Date(until.getTime() - days * 86_400_000);
    return (await getHistory(this.db, ctx.market.id, [itemId], since, until, this.ignoredProviders)).get(itemId) ?? [];
  }

  /**
   * Stored hourly prices of every item that could have been a deal in the last
   * `days` (up to the newest snapshot), for replaying /deals in a backtest.
   */
  async backtestSeries(ctx: MarketContext, days = TREND_DAYS): Promise<BacktestSeries[]> {
    const until = new Date((ctx.snapshot?.observedAt ?? ctx.now).getTime() + 1);
    const since = new Date(until.getTime() - days * 86_400_000);
    const history = await getBacktestHistory(this.db, ctx.market.id, since, until, this.ignoredProviders);
    const rows = await getItems(this.db, [...history.keys()]);
    return rows.map((r) => ({ item: toItemInfo(r), points: history.get(r.id)! }));
  }

  /**
   * Estimated units sold per day (and its trend) from listings that vanished
   * between stored snapshots. An estimate: cancellations look like sales.
   */
  async sales(ctx: MarketContext, itemId: number, days = SALES_DAYS): Promise<SalesSummary> {
    const until = ctx.snapshot?.observedAt ?? ctx.now;
    const since = new Date(until.getTime() - days * 86_400_000);
    return summarizeSales(await getSalesPoints(this.db, ctx.market.id, itemId, since, until, this.ignoredProviders), until, days);
  }

  /**
   * The Forever Commodity Index and economy health over the last `days`
   * (Blizzard data may be kept 30), from stored hourly prices and sales
   * estimates of the basket items. Catalog names replace the basket's own.
   */
  async economy(ctx: MarketContext, timeZone: string, days = TREND_DAYS): Promise<EconomyReport> {
    const until = new Date((ctx.snapshot?.observedAt ?? ctx.now).getTime() + 1);
    const since = new Date(until.getTime() - days * 86_400_000);
    const ids = FCI_BASKET.map((b) => b.id);
    const [history, sales, rows] = await Promise.all([
      getHistory(this.db, ctx.market.id, ids, since, until, this.ignoredProviders),
      getSalesPointsForItems(this.db, ctx.market.id, ids, since, until, this.ignoredProviders),
      getItems(this.db, ids),
    ]);
    const names = new Map(rows.map((r) => [r.id, r.name]));
    const basket = FCI_BASKET.map((b) => ({ ...b, name: names.get(b.id) ?? b.name }));
    return economyReport({ basket, history, sales, timeZone });
  }

  async quote(ctx: MarketContext, itemId: number, quantity: number): Promise<{ quote: Quote; book: BookLevel[]; history: PricePoint[]; view: ReturnType<typeof viewItemMarket> }> {
    const book = await this.book(ctx, itemId);
    const history = (await this.history(ctx, [itemId])).get(itemId) ?? [];
    return { quote: quoteBuy(book, quantity, { marketKey: ctx.market.key }), book, history, view: viewItemMarket(book, history) };
  }

  readonly reliability = new ReliabilityTracker();

  get liveProviders(): LiveProvider[] {
    return this.opts.liveProviders ?? [];
  }

  liveMarket(ctx: MarketContext): LiveMarket {
    return { ...marketIdentity(ctx.market), key: ctx.market.key, rulesetId: ctx.market.rulesetId };
  }

  private async callLive<T>(p: LiveProvider, fn: () => Promise<T>, errors: string[]): Promise<T | null> {
    try {
      const r = await fn();
      this.reliability.record(p.policy.id, true);
      return r;
    } catch (err) {
      if (!(err instanceof RateLimitedError)) this.reliability.record(p.policy.id, false);
      errors.push(`${p.policy.label}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** The stored snapshot as an observation (order book plus stored history). */
  snapshotObservation(ctx: MarketContext, itemId: number, book: BookLevel[], history: PricePoint[]): ItemObservation | null {
    if (!ctx.snapshot) return null;
    const policy = PROVIDER_POLICIES[ctx.snapshot.provider as ProviderId];
    const view = viewItemMarket(book, history);
    return {
      provider: (policy?.id ?? "fixture") as ProviderId,
      lineage: policy?.lineage ?? "fixture",
      itemId,
      marketKey: ctx.market.key,
      observedAt: ctx.snapshot.observedAt,
      fetchedAt: ctx.snapshot.fetchedAt,
      minUnitPrice: view.currentLowest,
      quantity: view.currentSupply,
      typicalPrice: view.typicalPrice,
      typicalLow: view.history.low,
      typicalHigh: view.history.high,
      soldPerDay: null,
      samples: view.history.samples,
      book,
      history,
      attribution: policy?.attribution.required || policy?.attribution.text ? { text: policy.attribution.text, url: policy.attribution.url, nofollow: policy.attribution.nofollow } : null,
    };
  }

  /**
   * Every source's view of one item, the selected observation and a cross-check.
   * Live providers are called here (cached, rate limited); nothing is stored.
   */
  async observeItem(ctx: MarketContext, itemId: number): Promise<Selection & { observations: ItemObservation[]; errors: string[] }> {
    const errors: string[] = [];
    const observations: ItemObservation[] = [];
    const book = await this.book(ctx, itemId);
    const history = (await this.history(ctx, [itemId])).get(itemId) ?? [];
    const snap = this.snapshotObservation(ctx, itemId, book, history);
    if (snap) observations.push(snap);
    const market = this.liveMarket(ctx);
    for (const p of this.liveProviders.filter((x) => x.supports(market))) {
      const r = await this.callLive(p, () => p.items(market, [itemId]), errors);
      if (r) observations.push(...r.filter((o) => o.itemId === itemId));
    }
    const sel = selectObservation({ observations, policies: policyFor as (id: ProviderId) => ProviderPolicy, reliability: (pol) => this.reliability.reliability(pol), now: ctx.now, staleAfterMs: this.staleAfterMs });
    return { ...sel, observations, errors };
  }

  /** Bulk per-item references from providers that offer a market summary (fresh ones only). */
  async references(ctx: MarketContext): Promise<{ byItem: Map<number, ItemObservation>; allByItem: Map<number, ItemObservation[]>; providers: ProviderPolicy[]; errors: string[] }> {
    const errors: string[] = [];
    const byItem = new Map<number, ItemObservation>();
    /** Every fresh observation per item, one per provider, for the price-agreement check. */
    const allByItem = new Map<number, ItemObservation[]>();
    const providers: ProviderPolicy[] = [];
    const market = this.liveMarket(ctx);
    for (const p of this.liveProviders.filter((x) => x.marketSummary && x.supports(market))) {
      const rows = await this.callLive(p, () => p.marketSummary!(market), errors);
      if (!rows) continue;
      providers.push(p.policy);
      for (const o of rows) {
        if (ctx.now.getTime() - o.observedAt.getTime() > this.staleAfterMs || o.typicalPrice === null) continue;
        const prev = byItem.get(o.itemId);
        if (!prev || o.observedAt > prev.observedAt) byItem.set(o.itemId, o);
        const all = allByItem.get(o.itemId) ?? [];
        all.push(o);
        allByItem.set(o.itemId, all);
      }
    }
    return { byItem, allByItem, providers, errors };
  }

  /** Live providers that refresh on a schedule rather than per command (AHPrice batch mode). */
  get batchProviders(): LiveProvider[] {
    return this.liveProviders.filter((p) => p.refreshBatch && (p.batchEveryMinutes ?? 0) > 0);
  }

  /** Refresh every batch provider. Results stay in the provider's memory only, for at most its retention time. */
  async refreshLiveBatches(now: Date): Promise<{ provider: string; priced: number; calls: number; error?: string }[]> {
    const providers = this.batchProviders;
    if (!providers.length) return [];
    const market = this.liveMarket(await this.context(now));
    const out = [];
    for (const p of providers.filter((x) => x.supports(market))) {
      const errors: string[] = [];
      const r = await this.callLive(p, () => p.refreshBatch!(market), errors);
      out.push({ provider: p.policy.id, ...(r ?? { priced: 0, calls: 0 }), ...(errors[0] ? { error: errors[0] } : {}) });
    }
    return out;
  }

  /** Status of every configured provider, for /ping and /market. */
  async providerStatuses(now: Date): Promise<{ label: string; mode: string; ok: boolean; detail: string; reliability: number }[]> {
    const out = [];
    if (this.opts.adapter) {
      const pol = PROVIDER_POLICIES[this.opts.adapter.provider as ProviderId];
      const h = await this.providerHealth(now);
      out.push({ label: this.opts.adapter.label, mode: "snapshot (stored)", ok: h.ok, detail: h.detail, reliability: pol ? this.reliability.reliability(pol) : 0 });
    }
    for (const p of this.liveProviders) {
      const h = await p.health();
      out.push({ label: p.policy.label, mode: "live (not stored)", ok: h.ok, detail: h.detail, reliability: this.reliability.reliability(p.policy) });
    }
    return out;
  }

  /** Preload every book and history for the engine (deals, crafts, invest). */
  async lookup(ctx: MarketContext): Promise<MarketLookup & { items: ItemRow[]; infos: ItemInfo[]; referenceSources: ProviderPolicy[]; referenceErrors: string[] }> {
    const rows = await getItems(this.db);
    const infos = rows.map(toItemInfo);
    const byId = new Map(infos.map((i) => [i.id, i]));
    const books = ctx.snapshot ? await getBooks(this.db, ctx.snapshot.id, ctx.market.key) : new Map<number, BookLevel[]>();
    const history = await this.history(
      ctx,
      rows.map((r) => r.id),
    );
    const refs = this.liveProviders.length
      ? await this.references(ctx)
      : { byItem: new Map<number, ItemObservation>(), allByItem: new Map<number, ItemObservation[]>(), providers: [], errors: [] };
    const reference = (id: number): MarketReference | null => {
      const o = refs.byItem.get(id);
      if (!o || o.typicalPrice === null) return null;
      const sources = (refs.allByItem.get(id) ?? [])
        .filter((x) => x.typicalPrice !== null)
        .map((x) => ({ source: policyFor(x.provider).label, typicalPrice: x.typicalPrice!, soldPerDay: x.soldPerDay }));
      return { typicalPrice: o.typicalPrice, typicalSupply: o.quantity, soldPerDay: o.soldPerDay, source: typicalLabel(o.provider), sources };
    };
    // Credit the stored snapshot's provider too (Blizzard) whenever its listings feed the result.
    const snapshotPolicy = ctx.snapshot ? (PROVIDER_POLICIES as Record<string, ProviderPolicy | undefined>)[ctx.snapshot.provider] : undefined;
    const referenceSources = snapshotPolicy && !refs.providers.includes(snapshotPolicy) ? [snapshotPolicy, ...refs.providers] : refs.providers;
    return {
      items: rows,
      infos,
      item: (id) => byId.get(id),
      book: (id) => books.get(id) ?? [],
      history: (id) => history.get(id) ?? [],
      reference,
      referenceSources,
      referenceErrors: refs.errors,
    };
  }

  /** Fetch from the provider and ingest. Every attempt is recorded in job_runs. */
  async refresh(now: Date): Promise<IngestResult & { error?: string }> {
    const adapter = this.opts.adapter;
    if (!adapter) throw new Error("No market adapter configured");
    const market = await ensureMarket(this.db, this.descriptor);
    const [run] = await this.db
      .insert(jobRuns)
      .values({ jobName: `ingest:${adapter.provider}`, dedupeKey: `${this.descriptor.key}@${now.toISOString()}`, scheduledFor: now, details: {} })
      .onConflictDoNothing()
      .returning({ id: jobRuns.id });
    try {
      const snapshot = await adapter.fetchSnapshot(marketIdentity(market));
      const result = await ingestSnapshot(this.db, market, snapshot, adapter.ttlDays);
      if (run) await this.db.update(jobRuns).set({ status: "ok", finishedAt: new Date(), details: { ...result, observedAt: snapshot.observedAt.toISOString() } }).where(eq(jobRuns.id, run.id));
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (run) await this.db.update(jobRuns).set({ status: "error", finishedAt: new Date(), details: { error: message } }).where(eq(jobRuns.id, run.id));
      return { status: "duplicate", snapshotId: null, listings: 0, items: 0, skipped: 0, error: message };
    }
  }
}

/**
 * The auction houses someone looks at: every house picked in /settings plus the
 * default. The hourly Blizzard download covers only these, so the database
 * holds listings for houses in use and nothing else.
 */
export async function selectedMarkets(db: Db, fallback: MarketDescriptor = NORMAL_HORDE_US): Promise<MarketDescriptor[]> {
  const rows = await db.selectDistinct({ key: userPreferences.marketKey }).from(userPreferences);
  const out = [fallback];
  for (const r of rows) {
    const m = marketByKey(r.key);
    if (m && !out.some((x) => x.key === m.key)) out.push(m);
  }
  return out;
}

/** Load the fixture catalog, its history and its current snapshot into the database. */
export async function seedFromFixture(db: Db, adapter: FixtureAdapter, market: MarketDescriptor = NORMAL_HORDE_US): Promise<IngestResult> {
  const row = await ensureMarket(db, market);
  await upsertCatalog(db, adapter.data);
  await ingestAggregates(db, row, adapter.provider, adapter.history(), adapter.ttlDays);
  return ingestSnapshot(db, row, await adapter.fetchSnapshot(marketIdentity(row)), adapter.ttlDays);
}
