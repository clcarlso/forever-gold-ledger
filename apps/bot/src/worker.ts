/**
 * Market worker: ingests a snapshot on start and then hourly, purges provider
 * data past its TTL, and records every run in job_runs. Use it with Postgres
 * (Docker). With PGlite the bot runs the same schedule itself (MARKET_INGEST_IN_BOT),
 * since PGlite allows only one process per data directory.
 */
import { createRuntime } from "@fgl/commands";
import { ingestTick, startHourlyIngest } from "./ingest-schedule";

const { commandEnv, handle } = await createRuntime();

if (process.argv.includes("--once")) {
  await ingestTick(commandEnv.market, handle.db);
  await handle.close();
} else if (!commandEnv.market.adapter) {
  // MARKET_PROVIDER=none: nothing to download. Stay up quietly so Docker does not restart us in a loop.
  console.log("MARKET_PROVIDER is none: the worker has nothing to download. Set MARKET_PROVIDER=blizzard to start hourly snapshots.");
  setInterval(() => {}, 1 << 30);
} else {
  startHourlyIngest(commandEnv.market, handle.db);
}