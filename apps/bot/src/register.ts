/**
 * Register slash commands.
 *
 * Default: to every server the bot is meant to work in (DISCORD_GUILD_ID plus
 * every id in DISCORD_ALLOWED_GUILD_IDS). Server commands appear instantly.
 * `--global`: once for every server the bot is in (Discord can take up to an
 * hour to show them), and the per-server copies are removed so nothing shows twice.
 * `--dry-run` prints the payload. Needs DISCORD_TOKEN and DISCORD_APPLICATION_ID.
 */
import { pathToFileURL } from "node:url";
import { DiscordAPIError, REST, Routes } from "discord.js";
import { loadDotEnv, loadEnv } from "@fgl/core";
import { buildAllCommands } from "./discord";
import { inviteUrl } from "./invite";

/** The servers to register in: the test server first, then the allowlist, without repeats. */
export function registerTargets(env: { DISCORD_GUILD_ID?: string; DISCORD_ALLOWED_GUILD_IDS: string[] }): string[] {
  return [...new Set([env.DISCORD_GUILD_ID, ...env.DISCORD_ALLOWED_GUILD_IDS].map((g) => g?.trim()).filter((g): g is string => !!g))];
}

/** Discord's "Missing Access": the bot has not been added to that server. */
const NOT_IN_SERVER = 50001;

async function main(): Promise<void> {
  loadDotEnv();
  const env = loadEnv();
  const global = process.argv.includes("--global");
  const missing = (["DISCORD_TOKEN", "DISCORD_APPLICATION_ID"] as const).filter((k) => !env[k]);
  const guilds = registerTargets(env);
  if (!global && guilds.length === 0) missing.push("DISCORD_GUILD_ID or DISCORD_ALLOWED_GUILD_IDS" as never);
  if (missing.length) {
    console.error(`Missing ${missing.join(", ")}. See README: Discord setup.`);
    process.exit(1);
  }
  const body = buildAllCommands();
  if (process.argv.includes("--dry-run")) {
    console.log(JSON.stringify(body, null, 2));
    return;
  }
  const appId = env.DISCORD_APPLICATION_ID!;
  const rest = new REST().setToken(env.DISCORD_TOKEN!);

  if (global) {
    await rest.put(Routes.applicationCommands(appId), { body });
    console.log(`Registered ${body.length} commands for every server the bot is in (Discord can take up to an hour to show them).`);
  }
  let failed = 0;
  for (const guildId of guilds) {
    try {
      await rest.put(Routes.applicationGuildCommands(appId, guildId), { body: global ? [] : body });
      console.log(global ? `Removed the server-only copies in ${guildId}.` : `Registered ${body.length} commands in server ${guildId}.`);
    } catch (err) {
      failed++;
      if (err instanceof DiscordAPIError && Number(err.code) === NOT_IN_SERVER) {
        console.error(`Server ${guildId}: the bot isn't in it yet. Add it with this link, then run this again:\n  ${inviteUrl(appId, guildId)}`);
      } else {
        console.error(`Server ${guildId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  if (failed) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
