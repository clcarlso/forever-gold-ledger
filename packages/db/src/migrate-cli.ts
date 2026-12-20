import { loadDotEnv, loadEnv, resolveDatabaseUrl } from "@fgl/core";
import { openMigratedDb } from "./client";

loadDotEnv();
const env = loadEnv();
const handle = await openMigratedDb(resolveDatabaseUrl(env.DATABASE_URL));
console.log(`Migrations applied (${handle.kind}).`);
await handle.close();
