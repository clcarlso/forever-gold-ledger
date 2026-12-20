import { describe, expect, it } from "vitest";
import { loadEnv } from "@fgl/core";
import type { MarketService } from "@fgl/market";
import { ingestInBot } from "../src/ingest-schedule";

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
