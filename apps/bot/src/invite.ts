/** Print the install link: bot + applications.commands scopes, zero permissions. */
import { loadDotEnv, loadEnv } from "@fgl/core";

export function inviteUrl(applicationId: string, guildId?: string): string {
  const u = new URL("https://discord.com/oauth2/authorize");
  u.searchParams.set("client_id", applicationId);
  u.searchParams.set("scope", "bot applications.commands");
  u.searchParams.set("permissions", "0");
  u.searchParams.set("integration_type", "0");
  if (guildId) {
    u.searchParams.set("guild_id", guildId);
    u.searchParams.set("disable_guild_select", "true");
  }
  return u.toString();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  loadDotEnv();
const env = loadEnv();
  if (!env.DISCORD_APPLICATION_ID) {
    console.error("Set DISCORD_APPLICATION_ID first.");
    process.exit(1);
  }
  console.log(inviteUrl(env.DISCORD_APPLICATION_ID, env.DISCORD_GUILD_ID));
}
