/**
 * One-off: remove the bundled sample ("fixture") data from your database once
 * the real catalog and live prices are in use. Stop the bot first.
 *
 *   pnpm db:purge-fixture
 *
 * 1. Copies an embedded (PGlite) database folder to <folder>-backup-<time> first.
 * 2. Loads the real catalog from Umbral Market (items and recipes).
 * 3. Deletes sample snapshots and history, sample recipes, and the made-up
 *    sample items. Real items keep their ids and get real names and categories.
 * Ledger records (transactions, positions, listings, cash) are never deleted.
 * If one refers to a sample-only item or recipe, nothing is deleted and the
 * references are listed instead.
 */
import { cpSync, existsSync } from "node:fs";
import { NORMAL_HORDE_US, loadDotEnv, loadEnv, resolveDatabaseUrl } from "@fgl/core";
import { migrateDb, openDb } from "@fgl/db";
import { FixtureInUseError, MarketService, UmbralMarketProvider, loadFixture, parseUmbralCatalogItems, purgeFixtureData, syncCatalogFromUmbral } from "@fgl/market";

loadDotEnv();
const env = loadEnv();
if (env.MARKET_PROVIDER === "fixture") {
  console.error("MARKET_PROVIDER is set to fixture in .env. Set it to none (or blizzard) first, then run this again.");
  process.exit(1);
}
const url = resolveDatabaseUrl(env.DATABASE_URL);
if (url.startsWith("pglite://") && !url.endsWith("memory")) {
  const dir = url.slice("pglite://".length);
  if (existsSync(dir)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const backup = `${dir}-backup-${stamp}`;
    cpSync(dir, backup, { recursive: true });
    console.log(`Backup of the database folder: ${backup}`);
  }
}

const handle = await openDb(url);
await migrateDb(handle, env.MIGRATIONS_DIR);
const market = new MarketService(handle.db, { market: NORMAL_HORDE_US });
const live = market.liveMarket(await market.context(new Date()));
const umbral = new UmbralMarketProvider();
const synced = await syncCatalogFromUmbral(handle.db, umbral, live);
console.log(`Real catalog loaded: ${synced.items} items, ${synced.recipes} recipes.`);
// Same call as the sync (served from the provider's cache): the ids that are real items on our auction house.
const realIds = new Set(parseUmbralCatalogItems(await umbral.houseItems(live)).map((i) => i.id));
try {
  const r = await purgeFixtureData(handle.db, loadFixture(env.FIXTURE_PATH), realIds);
  console.log(`Removed sample data: ${r.snapshots} snapshot(s) and history point set(s), ${r.recipes} sample recipe(s), ${r.items.length} made-up item(s)${r.items.length ? ` (${r.items.join(", ")})` : ""}.`);
  if (r.characters) console.log(`Cleared sample recipes from the learned list of ${r.characters} character(s); learn real ones with /settings learn.`);
} catch (err) {
  if (err instanceof FixtureInUseError) {
    console.error(err.message);
    process.exitCode = 1;
  } else throw err;
} finally {
  await handle.close();
}
