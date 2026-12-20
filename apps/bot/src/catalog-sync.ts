/**
 * Refresh the item and recipe catalog from Umbral Market (free, no key).
 * Stop the bot first when using the embedded database (PGlite allows one process).
 *
 *   pnpm catalog:sync
 */
import { NORMAL_HORDE_US, loadDotEnv, loadEnv, resolveDatabaseUrl } from "@fgl/core";
import { migrateDb, openDb } from "@fgl/db";
import { MarketService, UmbralMarketProvider, syncCatalogFromUmbral } from "@fgl/market";

loadDotEnv();
const env = loadEnv();
const handle = await openDb(resolveDatabaseUrl(env.DATABASE_URL));
await migrateDb(handle, env.MIGRATIONS_DIR);
const market = new MarketService(handle.db, { market: NORMAL_HORDE_US });
const r = await syncCatalogFromUmbral(handle.db, new UmbralMarketProvider(), market.liveMarket(await market.context(new Date())));
console.log(`Catalog synced from Umbral Market: ${r.items} items (${r.placeholders} reagent(s) not on the auction house, named "Item <id>"), ${r.recipes} recipes (${r.skippedRecipes} without a product item skipped).`);
await handle.close();
