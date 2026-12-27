/**
 * Hourly snapshot ingest + TTL purge (and listings older than a day pruned to price points), shared by `pnpm worker` and the bot.
 * Runs once at start, then at :05 past every hour.
 */
import { DEFAULT_TIMEZONE, formatLocal, nextLocalTime, type AppEnv } from "@fgl/core";
import { checkpointDb, type DbHandle } from "@fgl/db";
import { pruneOldListings, purgeExpiredSnapshots, selectedMarkets, type MarketService } from "@fgl/market";
import { log } from "./log";

/** Runs after each hourly download, e.g. the alert check. Its errors are logged, never thrown. */
export type AfterIngest = () => Promise<void>;

/** Download every auction house someone has picked in /settings (plus the default), purge expired rows, then checkpoint PGlite. */
export async function ingestTick(market: MarketService, handle: DbHandle, afterIngest?: AfterIngest): Promise<void> {
  const { db } = handle;
  const now = new Date();
  for (const m of await selectedMarkets(db, market.descriptor)) {
    const result = await market.forMarket(m).refresh(now);
    log(result.error ? "warn" : "info", "ingest", { market: m.key, ...result });
  }
  const purged = await purgeExpiredSnapshots(db, now);
  const pruned = await pruneOldListings(db, now);
  log("info", "purge", { purged, listingsPruned: pruned });
  if (afterIngest) await afterIngest().catch((err) => log("error", "after ingest failed", { error: String(err) }));
  await checkpointDb(handle).catch((err) => log("error", "checkpoint failed", { error: String(err) }));
}

/** Download one house now (a user just switched to a house with no listings yet). */
export async function ingestOne(market: MarketService): Promise<void> {
  const result = await market.refresh(new Date());
  log(result.error ? "warn" : "info", "ingest", { market: market.descriptor.key, ...result });
}

/** Start the hourly schedule (after one run now). Returns a stop function. */
export function startHourlyIngest(market: MarketService, handle: DbHandle, afterIngest?: AfterIngest): () => void {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const run = () => ingestTick(market, handle, afterIngest).catch((err) => log("error", "ingest failed", { error: String(err) }));
  const schedule = () => {
    if (stopped) return;
    const now = new Date();
    const next = new Date(Math.ceil((now.getTime() + 1) / 3600_000) * 3600_000 + 5 * 60_000); // :05 past each hour
    timer = setTimeout(async () => {
      await run();
      schedule();
    }, next.getTime() - now.getTime());
    log("info", "next ingest", { at: next.toISOString(), morningBrief: formatLocal(nextLocalTime(now, 5, 0, DEFAULT_TIMEZONE)) });
  };
  void run().then(schedule);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/**
 * Whether the bot runs the hourly ingest itself. PGlite allows one process per
 * data directory, so a separate worker cannot open it while the bot runs: with
 * PGlite the bot does it (MARKET_INGEST_IN_BOT=auto). With Postgres, run `pnpm worker`.
 */
export function ingestInBot(env: AppEnv, market: MarketService): boolean {
  if (!market.adapter || market.adapter.provider === "fixture") return false;
  if (env.MARKET_INGEST_IN_BOT === "on") return true;
  if (env.MARKET_INGEST_IN_BOT === "off") return false;
  return env.DATABASE_URL.startsWith("pglite://");
}
