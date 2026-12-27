import { describe, expect, it } from "vitest";
import { loadEnv, NORMAL_HORDE_US } from "@fgl/core";
import { openMigratedDb } from "@fgl/db";
import type { MarketService } from "@fgl/market";
import { ingestInBot, ingestTick } from "../src/ingest-schedule";

const market = (provider?: string) => ({ adapter: provider ? { provider } : undefined }) as unknown as MarketService;
const env = (vars: Record<string, string>) => loadEnv({ ...vars } as NodeJS.ProcessEnv);

describe("ingest in the bot", () => {
  it("runs with PGlite by default, since a second process cannot open the data folder", () => {
    expect(ingestInBot(env({ DATABASE_URL: "pglite://./.data/pglite" }), market("blizzard"))).toBe(true);
  });
  it("leaves it to the worker with Postgres", () => {
    expect(ingestInBot(env({ DATABASE_URL: "postgres://u:p@db:5432/fgl" }), market("blizzard"))).toBe(false);
    expect(ingestInBot(env({ DATABASE_URL: "postgres://u:p@db:5432/fgl", MARKET_INGEST_IN_BOT: "on" }), market("blizzard"))).toBe(true);
  });
  it("can be turned off, and never runs without a snapshot provider or for sample data", () => {
    expect(ingestInBot(env({ MARKET_INGEST_IN_BOT: "off" }), market("blizzard"))).toBe(false);
    expect(ingestInBot(env({}), market())).toBe(false);
    expect(ingestInBot(env({}), market("fixture"))).toBe(false);
  });
});

describe("hourly ingest", () => {
  it("checkpoints PGlite, even when the alert check fails, so a restart has little to replay", async () => {
    const handle = await openMigratedDb("pglite://memory");
    try {
      const redo = async () => String(((await handle.db.execute("select redo_lsn::text as lsn from pg_control_checkpoint()")) as unknown as { rows: { lsn: string }[] }).rows[0]!.lsn);
      const m = { descriptor: NORMAL_HORDE_US, forMarket: () => ({ refresh: async () => ({}) }) } as unknown as MarketService;
      const before = await redo();
      await ingestTick(m, handle, async () => {
        throw new Error("alerts down");
      });
      expect(await redo()).not.toBe(before);
    } finally {
      await handle.close();
    }
  });
});
