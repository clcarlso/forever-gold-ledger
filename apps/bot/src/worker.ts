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
} else {
  startHourlyIngest(commandEnv.market, handle.db);
}