import { eq } from "drizzle-orm";
import { NORMAL_HORDE_US, type MarketDescriptor } from "@fgl/core";
import { jobRuns, type Db } from "@fgl/db";
import {
  assessFreshness,
  DEFAULT_STALE_AFTER_MS,
  quoteBuy,
  viewItemMarket,
  type BookLevel,
  type Freshness,
  type ItemInfo,
  type MarketLookup,
  type PricePoint,
  type Quote,
} from "@fgl/engine";
import { FixtureAdapter } from "./fixture";
import { ingestAggregates, ingestSnapshot, upsertCatalog, type IngestResult } from "./ingest";
import {
  ensureMarket,
  getBook,
  getBooks,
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

export const SOURCE_LABELS: Record<string, string> = {
  fixture: "Fixture data (illustrative, not live)",
  blizzard: "Blizzard Battle.net API",
  "forever-ah": "Forever AH",
};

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
  adapter?: MarketAdapter;
  staleAfterMs?: number;
  historyDays?: number;
}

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

  private healthCache: { at: number; value: ProviderHealth } | null = null;

  /** Provider health, cached for 5 minutes so commands do not call the provider every time. */
  async providerHealth(now: Date): Promise<ProviderHealth> {
    if (!this.opts.adapter) return { ok: false, detail: "No provider configured" };
    if (this.healthCache && now.getTime() - this.healthCache.at < 5 * 60_000 && now.getTime() >= this.healthCache.at) return this.healthCache.value;
    const value = await this.opts.adapter.health();
    this.healthCache = { at: now.getTime(), value };
    return value;
  }

  get adapter(): MarketAdapter | undefined {
    return this.opts.adapter;
  }

  async context(now: Date): Promise<MarketContext> {
    const market = await ensureMarket(this.db, this.descriptor);
    const snapshot = (await latestSnapshot(this.db, market.id)) ?? null;
    const health = await this.providerHealth(now);
    const freshness = assessFreshness({
      observedAt: snapshot?.observedAt ?? null,
      now,
      staleAfterMs: this.staleAfterMs,
      providerAvailable: health.ok,
      providerError: health.ok ? undefined : health.detail,
    });
    const provider = snapshot?.provider ?? this.opts.adapter?.provider ?? "none";
    return { market, snapshot, freshness, sourceLabel: SOURCE_LABELS[provider] ?? provider, health, now };
  }

  async book(ctx: MarketContext, itemId: number): Promise<BookLevel[]> {
    if (!ctx.snapshot) return [];
    return getBook(this.db, ctx.snapshot.id, itemId, ctx.market.key);
  }

  async history(ctx: MarketContext, itemIds: number[]): Promise<Map<number, PricePoint[]>> {
    const until = ctx.snapshot ? new Date(ctx.snapshot.observedAt.getTime()) : ctx.now;
    const since = new Date(until.getTime() - this.historyDays * 86_400_000);
    return getHistory(this.db, ctx.market.id, itemIds, since, until);
  }

  async quote(ctx: MarketContext, itemId: number, quantity: number): Promise<{ quote: Quote; history: PricePoint[]; view: ReturnType<typeof viewItemMarket> }> {
    const book = await this.book(ctx, itemId);
    const history = (await this.history(ctx, [itemId])).get(itemId) ?? [];
    return { quote: quoteBuy(book, quantity, { marketKey: ctx.market.key }), history, view: viewItemMarket(book, history) };
  }

  /** Preload every book and history for the engine (deals, crafts, invest). */
  async lookup(ctx: MarketContext): Promise<MarketLookup & { items: ItemRow[]; infos: ItemInfo[] }> {
    const rows = await getItems(this.db);
    const infos = rows.map(toItemInfo);
    const byId = new Map(infos.map((i) => [i.id, i]));
    const books = ctx.snapshot ? await getBooks(this.db, ctx.snapshot.id, ctx.market.key) : new Map<number, BookLevel[]>();
    const history = await this.history(
      ctx,
      rows.map((r) => r.id),
    );
    return {
      items: rows,
      infos,
      item: (id) => byId.get(id),
      book: (id) => books.get(id) ?? [],
      history: (id) => history.get(id) ?? [],
    };
  }

  /** Fetch from the provider and ingest. Every attempt is recorded in job_runs. */
  async refresh(now: Date): Promise<IngestResult & { error?: string }> {
    const adapter = this.opts.adapter;
    if (!adapter) throw new Error("No market adapter configured");
    const market = await ensureMarket(this.db, this.descriptor);
    const [run] = await this.db
      .insert(jobRuns)
      .values({ jobName: `ingest:${adapter.provider}`, dedupeKey: now.toISOString(), scheduledFor: now, details: {} })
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

/** Load the fixture catalog, its history and its current snapshot into the database. */
export async function seedFromFixture(db: Db, adapter: FixtureAdapter, market: MarketDescriptor = NORMAL_HORDE_US): Promise<IngestResult> {
  const row = await ensureMarket(db, market);
  await upsertCatalog(db, adapter.data);
  await ingestAggregates(db, row, adapter.provider, adapter.history(), adapter.ttlDays);
  return ingestSnapshot(db, row, await adapter.fetchSnapshot(marketIdentity(row)), adapter.ttlDays);
}
