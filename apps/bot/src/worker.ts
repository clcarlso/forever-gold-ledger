/**
 * Market worker: ingests a snapshot on start and then hourly, purges provider
 * data past its TTL, and records every run in job_runs. Reports and alerts
 * (P1) will hang off the same Central-time scheduler.
 */
import { DEFAULT_TIMEZONE, formatLocal, nextLocalTime } from "@fgl/core";
import { createRuntime } from "@fgl/commands";
import { purgeExpiredSnapshots } from "@fgl/market";
import { log } from "./log";

const { commandEnv, handle } = await createRuntime();
const market = commandEnv.market;

async function tick(): Promise<void> {
  const now = new Date();
  const result = await market.refresh(now);
  const purged = await purgeExpiredSnapshots(handle.db, now);
  log(result.error ? "warn" : "info", "ingest", { ...result, purged });
}

function scheduleHourly(): void {
  const now = new Date();
  const next = new Date(Math.ceil((now.getTime() + 1) / 3600_000) * 3600_000 + 5 * 60_000); // :05 past each hour
  setTimeout(async () => {
    await tick().catch((err) => log("error", "ingest failed", { error: String(err) }));
    scheduleHourly();
  }, next.getTime() - now.getTime());
  log("info", "next ingest", { at: next.toISOString(), morningBrief: formatLocal(nextLocalTime(now, 5, 0, DEFAULT_TIMEZONE)) });
}

await tick();
if (!process.argv.includes("--once")) scheduleHourly();
else await handle.close();
