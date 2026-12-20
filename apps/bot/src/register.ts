/**
 * Register slash commands to the owner's test guild (instant updates, never global).
 * Needs DISCORD_TOKEN, DISCORD_APPLICATION_ID and DISCORD_GUILD_ID.
 */
import { REST, Routes } from "discord.js";
import { loadDotEnv, loadEnv } from "@fgl/core";
import { buildAllCommands } from "./discord";

loadDotEnv();
const env = loadEnv();
const missing = (["DISCORD_TOKEN", "DISCORD_APPLICATION_ID", "DISCORD_GUILD_ID"] as const).filter((k) => !env[k]);
if (missing.length) {
  console.error(`Missing ${missing.join(", ")}. See README: Discord setup.`);
  process.exit(1);
}
const body = buildAllCommands();
if (process.argv.includes("--dry-run")) {
  console.log(JSON.stringify(body, null, 2));
  process.exit(0);
}
const rest = new REST().setToken(env.DISCORD_TOKEN!);
await rest.put(Routes.applicationGuildCommands(env.DISCORD_APPLICATION_ID!, env.DISCORD_GUILD_ID!), { body });
console.log(`Registered ${body.length} commands to guild ${env.DISCORD_GUILD_ID}.`);
