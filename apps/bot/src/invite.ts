/**
 * Print the install link: bot + applications.commands scopes, and only the
 * Pin Messages permission (so /panel can pin itself).
 * `pnpm bot:invite-url` lets you pick any server; `-- --guild <id>` locks the link to one.
 */
import { pathToFileURL } from "node:url";
import { PermissionFlagsBits } from "discord.js";
import { loadDotEnv, loadEnv } from "@fgl/core";

export const INVITE_PERMISSIONS = PermissionFlagsBits.PinMessages;

export function inviteUrl(applicationId: string, guildId?: string): string {
  const u = new URL("https://discord.com/oauth2/authorize");
  u.searchParams.set("client_id", applicationId);
  u.searchParams.set("scope", "bot applications.commands");
  u.searchParams.set("permissions", INVITE_PERMISSIONS.toString());
  u.searchParams.set("integration_type", "0");
  if (guildId) {
    u.searchParams.set("guild_id", guildId);
    u.searchParams.set("disable_guild_select", "true");
  }
  return u.toString();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  loadDotEnv();
  const env = loadEnv();
  if (!env.DISCORD_APPLICATION_ID) {
    console.error("Set DISCORD_APPLICATION_ID first.");
    process.exit(1);
  }
  const at = process.argv.indexOf("--guild");
  console.log(inviteUrl(env.DISCORD_APPLICATION_ID, at > 0 ? process.argv[at + 1] : undefined));
}
