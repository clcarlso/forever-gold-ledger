import { openMigratedDb, type DbHandle } from "@fgl/db";
import { loadFixture, upsertCatalog } from "@fgl/market";
import { Ledger } from "@fgl/ledger";

export async function setupLedger(): Promise<{ handle: DbHandle; ledger: Ledger }> {
  const handle = await openMigratedDb(process.env.TEST_DATABASE_URL ?? "pglite://memory");
  await upsertCatalog(handle.db, loadFixture());
  return { handle, ledger: new Ledger(handle.db) };
}

let n = 0;
export const iid = (label = "i") => `${label}-${++n}-${Math.random().toString(36).slice(2, 8)}`;

export const COPPER_BAR = 2840;
export const TIN_BAR = 3576;
export const BRONZE_BAR = 2841;
export const IRON_BAR = 3575;
export const SMELT_BRONZE = 1003; // 1 Copper Bar + 1 Tin Bar -> 2 Bronze Bar
export const WRISTGUARDS_RECIPE = 3003; // 5 Copper Bar + 1 Weak Flux -> 1 Azure Skyforged Wristguards
export const WEAK_FLUX = 2880;
export const WRISTGUARDS = 900003;
