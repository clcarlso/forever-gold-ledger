/**
 * Discord bot entry point. Needs DISCORD_TOKEN. Uses only the Guilds intent
 * (no message content) and replies through interactions, so it needs no
 * channel permissions for P0.
 */
import { Client, Events, GatewayIntentBits, type Interaction } from "discord.js";
import { autocomplete, authorize, createRuntime, errorReply, execute, findCommand, syncCharacters } from "@fgl/commands";
import { EPHEMERAL, invocationFromInteraction, toDiscordReply } from "./discord";
import { ingestInBot, startHourlyIngest } from "./ingest-schedule";
import { log } from "./log";

const { env, commandEnv, handle } = await createRuntime();
if (!env.DISCORD_TOKEN) {
  console.error("DISCORD_TOKEN is not set. See README: Discord setup.");
  process.exit(1);
}
if (env.NODE_ENV === "production" && env.DISCORD_ALLOWED_GUILD_IDS.length === 0) {
  console.error("Refusing to start in production without DISCORD_ALLOWED_GUILD_IDS.");
  process.exit(1);
}

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, (c) => {
  log("info", "ready", { user: c.user.tag, guilds: c.guilds.cache.size });
  startLiveBatches();
  startCharacterSync();
  if (ingestInBot(env, commandEnv.market)) {
    log("info", "market ingest runs in the bot", { provider: commandEnv.market.adapter!.provider });
    stopIngest = startHourlyIngest(commandEnv.market, handle.db);
  }
});

/** Hourly snapshot ingest, when this process owns it (PGlite; see ingest-schedule.ts). */
let stopIngest: (() => void) | null = null;

/**
 * Batch providers (AHPrice) are refreshed here, inside the bot, because their
 * answers live only in this process's memory: they are never written to the database.
 */
let batchTimer: NodeJS.Timeout | null = null;
function startLiveBatches(): void {
  const providers = commandEnv.market.batchProviders;
  if (!providers.length) return;
  const everyMs = Math.min(...providers.map((p) => p.batchEveryMinutes!)) * 60_000;
  const run = async () => {
    const results = await commandEnv.market.refreshLiveBatches(new Date());
    for (const r of results) log(r.error ? "warn" : "info", "live batch", r);
  };
  void run().catch((err) => log("error", "live batch failed", { error: String(err) }));
  batchTimer = setInterval(() => void run().catch((err) => log("error", "live batch failed", { error: String(err) })), everyMs);
}

/**
 * Characters linked with /settings character are reloaded from Blizzard every
 * hour, so new recipes and skill points show up without typing them in.
 * Blizzard updates a profile when the player logs out.
 */
let characterTimer: NodeJS.Timeout | null = null;
function startCharacterSync(): void {
  if (!commandEnv.characters) return;
  const run = async () => {
    for (const r of await syncCharacters(commandEnv)) log(r.ok ? "info" : "warn", "character sync", r);
  };
  void run().catch((err) => log("error", "character sync failed", { error: String(err) }));
  characterTimer = setInterval(() => void run().catch((err) => log("error", "character sync failed", { error: String(err) })), 60 * 60_000);
}

client.on(Events.InteractionCreate, async (interaction: Interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      const caller = { discordUserId: interaction.user.id, guildId: interaction.guildId };
      if (!authorize(commandEnv, caller).ok) return interaction.respond([]);
      const focused = interaction.options.getFocused(true);
      const spec = findCommand(interaction.commandName);
      const sub = interaction.options.getSubcommand(false);
      const opts = sub ? spec?.subcommands?.find((s) => s.name === sub)?.options : spec?.options;
      const kind = opts?.find((o) => o.name === focused.name)?.autocomplete;
      if (!kind) return interaction.respond([]);
      return interaction.respond(await autocomplete(commandEnv, kind, String(focused.value)));
    }
    if (!interaction.isChatInputCommand()) return;
    const spec = findCommand(interaction.commandName);
    const ephemeral = spec?.ephemeral ?? true;
    const started = Date.now();
    if (spec?.defer) await interaction.deferReply({ flags: ephemeral ? EPHEMERAL : undefined });
    const reply = await execute(commandEnv, invocationFromInteraction(interaction));
    const payload = toDiscordReply(reply);
    if (interaction.deferred) await interaction.editReply(payload);
    else await interaction.reply({ ...payload, content: payload.content ?? undefined, flags: reply.ephemeral ? EPHEMERAL : undefined });
    log("info", "command", { command: interaction.commandName, user: interaction.user.id, ms: Date.now() - started });
  } catch (err) {
    log("error", "interaction failed", { error: err instanceof Error ? err.message : String(err) });
    if (interaction.isRepliable()) {
      const payload = toDiscordReply(errorReply("Something went wrong. Nothing was recorded twice; you can retry."));
      if (interaction.deferred || interaction.replied) await interaction.editReply(payload).catch(() => {});
      else await interaction.reply({ embeds: payload.embeds, flags: EPHEMERAL }).catch(() => {});
    }
  }
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    if (batchTimer) clearInterval(batchTimer);
    if (characterTimer) clearInterval(characterTimer);
    stopIngest?.();
    await client.destroy();
    await handle.close();
    process.exit(0);
  });
}

await client.login(env.DISCORD_TOKEN);
