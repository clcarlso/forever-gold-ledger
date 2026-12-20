/**
 * Hourly snapshot ingest + TTL purge, shared by `pnpm worker` and the bot.
 * Runs once at start, then at :05 past every hour.
 */
import { DEFAULT_TIMEZONE, formatLocal, nextLocalTime, type AppEnv } from "@fgl/core";
import type { Db } from "@fgl/db";
import { purgeExpiredSnapshots, type MarketService } from "@fgl/market";
import { log } from "./log";

export async function ingestTick(market: MarketService, db: Db): Promise<void> {
  const now = new Date();
  const result = await market.refresh(now);
  const purged = await purgeExpiredSnapshots(db, now);
  log(result.error ? "warn" : "info", "ingest", { ...result, purged });
}

/** Start the hourly schedule (after one run now). Returns a stop function. */
export function startHourlyIngest(market: MarketService, db: Db): () => void {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const run = () => ingestTick(market, db).catch((err) => log("error", "ingest failed", { error: String(err) }));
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
