import { z } from "zod";

const csv = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** postgres://... for Postgres, or pglite://<dir> / pglite://memory for embedded PGlite. */
  DATABASE_URL: z.string().default("pglite://./.data/pglite"),
  /**
   * Stored order books (snapshots). "none" (default): no stored snapshot, prices come from LIVE_PROVIDERS.
   * "fixture": bundled sample data, for tests and demos only. "blizzard": hourly auction snapshots.
   */
  MARKET_PROVIDER: z.enum(["none", "fixture", "blizzard", "forever-ah"]).default("none"),
  MARKET_KEY: z.string().default("us-normal-horde"),
  STALE_AFTER_MINUTES: z.coerce.number().int().positive().default(120),
  /** Run the hourly snapshot ingest inside the bot. auto = on with PGlite (one process per data dir), off with Postgres (run `pnpm worker`). */
  MARKET_INGEST_IN_BOT: z.enum(["auto", "on", "off"]).default("auto"),
  FIXTURE_PATH: z.string().optional(),
  FIXTURE_REBASE_TO_NOW: z
    .string()
    .optional()
    .transform((v) => v !== "false"),

  DISCORD_TOKEN: z.string().optional(),
  DISCORD_APPLICATION_ID: z.string().optional(),
  DISCORD_GUILD_ID: z.string().optional(),
  DISCORD_ALLOWED_GUILD_IDS: csv,
  DISCORD_ALLOWED_USER_IDS: csv,

  BLIZZARD_CLIENT_ID: z.string().optional(),
  BLIZZARD_CLIENT_SECRET: z.string().optional(),
  BLIZZARD_API_HOST: z.string().default("https://us.api.blizzard.com"),
  BLIZZARD_OAUTH_URL: z.string().default("https://oauth.battle.net/token"),
  /** Auction route; {rulesetId} and {houseId} are substituted. Checked on WoW: Forever 2026-12-20. The old /data/wow/auctions/{houseId} counts as unset. */
  BLIZZARD_AUCTIONS_PATH: z.string().default("/data/wow/ruleset/{rulesetId}/auctions/{houseId}"),
  /** Commodities route (ore, bars, cloth...). Unset = the auction route + "/commodities"; "none" = skip. */
  BLIZZARD_COMMODITIES_PATH: z.string().optional(),
  BLIZZARD_NAMESPACE: z.string().default("dynamic-forever-us"),
  /** Character profiles (/settings character): realmless first-surname routes on WoW: Forever. */
  BLIZZARD_PROFILE_NAMESPACE: z.string().default("profile-forever-us"),
  BLIZZARD_LOCALE: z.string().default("en_US"),
  /** Item icons: static namespaces tried in order (Forever's isn't documented; item ids and icons match Classic). "none" = no icons. */
  /** Where vendor sell prices come from: Wago Tools (free, no key), or "none". */
  VENDOR_PRICES: z.enum(["wago", "none"]).default("wago"),
  /**
   * Quests, item sources and gear stats for /source and gear upgrades: "on" downloads them
   * weekly from QuestieDB (GitHub), Wago Tools and Blizzard (no extra keys); "none" = off.
   */
  GAME_DATA: z.enum(["on", "none"]).default("on"),
  /** Static namespace with Forever's own items and quests. */
  BLIZZARD_STATIC_NAMESPACE: z.string().default("static-forever-us"),
  BLIZZARD_MEDIA_NAMESPACES: z.string().default("static-forever-us,static-classic1x-us,static-classic-us"),

  /**
   * Live providers queried on demand (never stored), comma-separated:
   * ahledger, ahprice, auctionhouse-fyi, umbral-market. Empty = none are called.
   */
  LIVE_PROVIDERS: csv.pipe(z.array(z.enum(["ahledger", "ahprice", "auctionhouse-fyi", "umbral-market"]))),
  AHLEDGER_API_KEY: z.string().optional(),
  AHPRICE_API_KEY: z.string().optional(),
  /** Download AHPrice's whole market every N minutes and answer from it in between (0 = call per command). */
  AHPRICE_BATCH_MINUTES: z.coerce.number().int().min(0).default(15),
  AUCTIONHOUSE_FYI_API_KEY: z.string().optional(),

  FOREVER_AH_BASE_URL: z.string().optional(),
  FOREVER_AH_API_KEY: z.string().optional(),

  DASHBOARD_URL: z.string().optional(),
  /** Discord OAuth2 client secret for dashboard sign-in (server only). */
  DISCORD_CLIENT_SECRET: z.string().optional(),
  /** At least 32 random characters; signs dashboard session cookies. */
  SESSION_SECRET: z.string().optional(),
  /** Local development only: sign in to the dashboard as this Discord user id without OAuth. Ignored in production. */
  DASHBOARD_DEV_USER_ID: z.string().optional(),
  /** Override migration and fixture locations (used by the bundled dashboard). */
  MIGRATIONS_DIR: z.string().optional(),
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): AppEnv {
  return envSchema.parse(source);
}
