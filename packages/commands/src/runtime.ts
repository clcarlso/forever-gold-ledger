import { loadDotEnv, loadEnv, marketByKey, NORMAL_HORDE_US, resolveDatabaseUrl, type AppEnv } from "@fgl/core";
import { migrateDb, openDb, type DbHandle } from "@fgl/db";
import { Ledger } from "@fgl/ledger";
import {
  BlizzardAdapter,
  BlizzardProfileClient,
  BlizzardItemDetails,
  BlizzardTalents,
  BlizzardItemMediaClient,
  BlizzardStaticClient,
  LiveQuestSource,
  WagoGear,
  WagoVendorPrices,
  ItemIconCache,
  resolveAuctionsPath,
  FixtureAdapter,
  ForeverAhAdapter,
  MarketService,
  getRecipes,
  catalogLoaded,
  syncCatalogFromUmbral,
  seedFromFixture,
  upsertCatalog,
  AhledgerProvider,
  AhpriceProvider,
  AuctionhouseFyiProvider,
  UmbralMarketProvider,
  BaseLiveProvider,
  type LiveProvider,
  type MarketAdapter,
} from "@fgl/market";
import type { CommandEnv } from "./handlers";

export function createAdapter(env: AppEnv, now: () => Date = () => new Date()): MarketAdapter | undefined {
  switch (env.MARKET_PROVIDER) {
    case "none":
      return undefined;
    case "blizzard":
      if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET) {
        throw new Error("MARKET_PROVIDER=blizzard needs BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET");
      }
      return new BlizzardAdapter({
        clientId: env.BLIZZARD_CLIENT_ID,
        clientSecret: env.BLIZZARD_CLIENT_SECRET,
        apiHost: env.BLIZZARD_API_HOST,
        oauthUrl: env.BLIZZARD_OAUTH_URL,
        auctionsPath: resolveAuctionsPath(env.BLIZZARD_AUCTIONS_PATH),
        commoditiesPath: env.BLIZZARD_COMMODITIES_PATH === "none" ? "" : env.BLIZZARD_COMMODITIES_PATH,
        namespace: env.BLIZZARD_NAMESPACE,
        locale: env.BLIZZARD_LOCALE,
      });
    case "forever-ah":
      return new ForeverAhAdapter({ baseUrl: env.FOREVER_AH_BASE_URL, apiKey: env.FOREVER_AH_API_KEY });
    case "fixture":
      return new FixtureAdapter({ file: env.FIXTURE_PATH, rebaseToNow: env.FIXTURE_REBASE_TO_NOW ? { now, ageMinutes: 20 } : undefined });
  }
}

export function createLiveProviders(env: AppEnv, now: () => Date = () => new Date()): LiveProvider[] {
  return env.LIVE_PROVIDERS.map((id) => {
    switch (id) {
      case "ahledger":
        return new AhledgerProvider({ apiKey: env.AHLEDGER_API_KEY, now });
      case "ahprice":
        return new AhpriceProvider({ apiKey: env.AHPRICE_API_KEY, now, batchEveryMinutes: env.AHPRICE_BATCH_MINUTES });
      case "auctionhouse-fyi":
        return new AuctionhouseFyiProvider({ apiKey: env.AUCTIONHOUSE_FYI_API_KEY, now });
      case "umbral-market":
        return new UmbralMarketProvider({ now });
    }
  });
}

/** Item icons for replies, when there is a Blizzard client and BLIZZARD_MEDIA_NAMESPACES isn't "none". */
export function createIcons(env: AppEnv, now: () => Date = () => new Date()): ItemIconCache | undefined {
  const namespaces = env.BLIZZARD_MEDIA_NAMESPACES.split(",").map((n) => n.trim()).filter((n) => n && n !== "none");
  if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET || !namespaces.length) return undefined;
  let warned = false;
  return new ItemIconCache(
    new BlizzardItemMediaClient({
      clientId: env.BLIZZARD_CLIENT_ID,
      clientSecret: env.BLIZZARD_CLIENT_SECRET,
      apiHost: env.BLIZZARD_API_HOST,
      oauthUrl: env.BLIZZARD_OAUTH_URL,
      namespaces,
      locale: env.BLIZZARD_LOCALE,
      now,
    }),
    {
      now,
      // One line, not one per item: a bad client or a Blizzard outage would otherwise flood the log.
      onError: (itemId, err) => {
        if (warned) return;
        warned = true;
        console.error(`Item icons unavailable (item ${itemId}: ${err instanceof Error ? err.message : String(err)}). Replies go on without them.`);
      },
    },
  );
}

export interface Runtime {
  env: AppEnv;
  handle: DbHandle;
  commandEnv: CommandEnv;
}

/**
 * Open the database, run migrations and build services. The item and recipe
 * catalog comes from Umbral Market on first start; the bundled sample data is
 * used only when MARKET_PROVIDER=fixture (tests and demos).
 */
export async function createRuntime(overrides: Partial<Record<string, string>> = {}, now: () => Date = () => new Date()): Promise<Runtime> {
  loadDotEnv();
  const env = loadEnv({ ...process.env, ...overrides });
  const handle = await openDb(resolveDatabaseUrl(env.DATABASE_URL));
  await migrateDb(handle, env.MIGRATIONS_DIR);
  const adapter = createAdapter(env, now);
  const liveProviders = createLiveProviders(env, now);
  // Drop cached provider answers as soon as their cache time ends (AHledger terms), even if never read again.
  if (liveProviders.length) setInterval(() => liveProviders.forEach((p) => p instanceof BaseLiveProvider && p.purgeCache()), 15_000).unref();
  const fixtureMode = adapter instanceof FixtureAdapter;
  const market = new MarketService(handle.db, {
    // Default house for new users; each user can pick another in /settings.
    market: marketByKey(env.MARKET_KEY) ?? NORMAL_HORDE_US,
    adapter,
    liveProviders,
    staleAfterMs: env.STALE_AFTER_MINUTES * 60_000,
    // Sample data left in the database from earlier runs is never shown next to real sources.
    ignoreProviders: fixtureMode ? [] : ["fixture"],
  });
  let defaultCharacter: CommandEnv["defaultCharacter"];
  if (fixtureMode) {
    // Tests and demos: the bundled sample catalog, snapshot and character.
    defaultCharacter = adapter.data.defaultCharacter;
    const empty = (await getRecipes(handle.db)).length === 0;
    if (empty) await seedFromFixture(handle.db, adapter, NORMAL_HORDE_US);
    else if (env.FIXTURE_REBASE_TO_NOW) await market.refresh(now());
  } else if (!(await catalogLoaded(handle.db))) {
    // The real item and recipe catalog comes from Umbral Market (free, no key). Refresh it with `pnpm catalog:sync`.
    const umbral = liveProviders.find((p): p is UmbralMarketProvider => p instanceof UmbralMarketProvider) ?? new UmbralMarketProvider({ now });
    try {
      const r = await syncCatalogFromUmbral(handle.db, umbral, market.liveMarket(await market.context(now())));
      console.error(`Item catalog loaded from Umbral Market: ${r.items} items, ${r.recipes} recipes.`);
    } catch (err) {
      console.error(`Could not load the item catalog from Umbral Market (${err instanceof Error ? err.message : String(err)}). Run \`pnpm catalog:sync\` later.`);
    }
  }
  const gameData = !fixtureMode && env.GAME_DATA !== "none";
  const staticClient =
    !fixtureMode && env.BLIZZARD_CLIENT_ID && env.BLIZZARD_CLIENT_SECRET
      ? new BlizzardStaticClient({
          clientId: env.BLIZZARD_CLIENT_ID,
          clientSecret: env.BLIZZARD_CLIENT_SECRET,
          apiHost: env.BLIZZARD_API_HOST,
          oauthUrl: env.BLIZZARD_OAUTH_URL,
          namespace: env.BLIZZARD_STATIC_NAMESPACE,
          locale: env.BLIZZARD_LOCALE,
          now,
        })
      : undefined;
  const commandEnv: CommandEnv = {
    db: handle.db,
    market,
    ledger: new Ledger(handle.db),
    now,
    dashboardUrl: env.DASHBOARD_URL,
    allowedGuildIds: env.DISCORD_ALLOWED_GUILD_IDS,
    allowedUserIds: env.DISCORD_ALLOWED_USER_IDS,
    defaultCharacter,
    characters:
      env.BLIZZARD_CLIENT_ID && env.BLIZZARD_CLIENT_SECRET
        ? new BlizzardProfileClient({
            clientId: env.BLIZZARD_CLIENT_ID,
            clientSecret: env.BLIZZARD_CLIENT_SECRET,
            apiHost: env.BLIZZARD_API_HOST,
            oauthUrl: env.BLIZZARD_OAUTH_URL,
            namespace: env.BLIZZARD_PROFILE_NAMESPACE,
            locale: env.BLIZZARD_LOCALE,
            now,
          })
        : undefined,
    icons: createIcons(env, now),
    vendorPrices: fixtureMode || env.VENDOR_PRICES === "none" ? undefined : new WagoVendorPrices(),
    quests: gameData && staticClient ? new LiveQuestSource(staticClient) : undefined,
    gear: gameData ? new WagoGear() : undefined,
    talents: staticClient ? new BlizzardTalents(staticClient, now) : undefined,
    itemDetails: staticClient ? new BlizzardItemDetails(staticClient) : undefined,
  };
  return { env, handle, commandEnv };
}
