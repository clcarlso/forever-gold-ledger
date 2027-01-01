/**
 * Discord bot entry point. Needs DISCORD_TOKEN. Uses only the Guilds intent
 * (no message content) and replies through interactions, so it needs no
 * channel permissions for P0.
 */
import { Client, Events, GatewayIntentBits, type Interaction } from "discord.js";
import { autocomplete, authorize, createRuntime, errorReply, execute, findCommand, handleComponent, syncCharacters } from "@fgl/commands";
import { selectedMarkets, syncGear, syncSources, syncVendorPrices } from "@fgl/market";
import { handleQuickAction, isQuickAction } from "./components";
import { EPHEMERAL, invocationFromInteraction, modalFields, toDiscordModal, toDiscordReply } from "./discord";
import { alertCheck, startAlertDelivery } from "./alerts";
import { ingestInBot, ingestOne, startHourlyIngest } from "./ingest-schedule";
import { log } from "./log";
import { postPanel, startPanelRefresh } from "./panel";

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
  startVendorPrices();
  startGameData();
  // Alert DMs are queued by the hourly check (here or in the worker) and sent from here.
  stopAlerts = startAlertDelivery(c, commandEnv);
  stopPanels = startPanelRefresh(c, commandEnv);
  if (ingestInBot(env, commandEnv.market)) {
    log("info", "market ingest runs in the bot", { provider: commandEnv.market.adapter!.provider });
    stopIngest = startHourlyIngest(commandEnv.market, handle.db, alertCheck(commandEnv));
    // A user switched to a house nobody had picked: download it now instead of at the next :05.
    commandEnv.onMarketSelected = (m) => void ingestOne(m).catch((err) => log("error", "ingest failed", { error: String(err) }));
  }
});

/** Hourly snapshot ingest, when this process owns it (PGlite; see ingest-schedule.ts). */
let stopIngest: (() => void) | null = null;
let stopAlerts: (() => void) | null = null;
let stopPanels: (() => void) | null = null;

/**
 * Batch providers (AHPrice) are refreshed here, inside the bot, because their
 * answers live only in this process's memory: they are never written to the database.
 * With several houses in use, each tick downloads the next house in turn, so the
 * number of calls stays within the provider's limits however many houses are picked.
 */
let batchTimer: NodeJS.Timeout | null = null;
function startLiveBatches(): void {
  const providers = commandEnv.market.batchProviders;
  if (!providers.length) return;
  const everyMs = Math.min(...providers.map((p) => p.batchEveryMinutes!)) * 60_000;
  let turn = 0;
  const run = async () => {
    const houses = await selectedMarkets(handle.db, commandEnv.market.descriptor);
    const m = houses[turn++ % houses.length]!;
    const results = await commandEnv.market.forMarket(m).refreshLiveBatches(new Date());
    for (const r of results) log(r.error ? "warn" : "info", "live batch", { market: m.key, ...r });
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

/**
 * Vendor sell prices for Vendor flips: downloaded in the background on first
 * start, then weekly or when the catalog has new items. A failed download is
 * tried again an hour later.
 */
let vendorTimer: NodeJS.Timeout | null = null;
function startVendorPrices(): void {
  const source = commandEnv.vendorPrices;
  if (!source) return;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const r = await syncVendorPrices(handle.db, source);
      if (r) log("info", "vendor prices", { ...r });
    } catch (err) {
      log("error", "vendor prices failed", { error: String(err) });
    } finally {
      running = false;
    }
  };
  void run();
  vendorTimer = setInterval(() => void run(), 60 * 60_000);
}

/**
 * Quests, item sources and gear stats: downloaded on first start and then weekly,
 * here because the bot owns the database. A failed download keeps the old data and
 * is tried again an hour later.
 */
let gameDataTimer: NodeJS.Timeout | null = null;
function startGameData(): void {
  const { gear, quests } = commandEnv;
  if (!gear && !quests) return;
  let running = false;
  const step = async (what: string, work: () => Promise<object | null>) => {
    try {
      const r = await work();
      if (r) log("info", what, { ...r });
    } catch (err) {
      log("error", `${what} failed`, { error: String(err) });
    }
  };
  const run = async () => {
    if (running) return;
    running = true;
    if (gear) await step("gear stats", () => syncGear(handle.db, gear));
    if (quests) await step("quest data", () => syncSources(handle.db, quests));
    running = false;
  };
  void run();
  gameDataTimer = setInterval(() => void run(), 60 * 60_000);
}

client.on(Events.InteractionCreate, async (interaction: Interaction) => {
  try {
    if ((interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) && isQuickAction(interaction.customId)) {
      await handleQuickAction(commandEnv, interaction);
      log("info", "component", { id: interaction.customId, user: interaction.user.id });
      return;
    }
    if ((interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) && interaction.customId.startsWith("fgl:")) {
      const caller = { discordUserId: interaction.user.id, displayName: interaction.user.username, guildId: interaction.guildId };
      const result = await handleComponent(commandEnv, {
        customId: interaction.customId,
        values: interaction.isStringSelectMenu() ? interaction.values : undefined,
        fields: interaction.isModalSubmit() ? modalFields(interaction) : undefined,
        interactionId: interaction.id,
        caller,
      });
      if ("modal" in result) {
        if (!interaction.isModalSubmit()) await interaction.showModal(toDiscordModal(result.modal));
        return;
      }
      const payload = toDiscordReply(result.update);
      // Replace the ephemeral panel the click came from; a modal opened elsewhere gets its own reply.
      if (interaction.isModalSubmit() && !interaction.isFromMessage()) await interaction.reply({ embeds: payload.embeds, components: payload.components, files: payload.files, flags: EPHEMERAL });
      else await interaction.update({ embeds: payload.embeds, components: payload.components, files: payload.files, attachments: [], content: payload.content ?? null });
      log("info", "component", { id: interaction.customId, user: interaction.user.id });
      return;
    }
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
    // /search with nothing typed opens a form, which must be the first answer; with an item it works like /price.
    const opensForm = interaction.commandName === "search" && !interaction.options.getString("item");
    if (spec?.defer && !opensForm) await interaction.deferReply({ flags: ephemeral ? EPHEMERAL : undefined });
    const reply = await execute(commandEnv, invocationFromInteraction(interaction));
    if (reply.modal && !interaction.deferred) return await interaction.showModal(toDiscordModal(reply.modal));
    const payload = toDiscordReply(reply);
    if (interaction.deferred) await interaction.editReply(payload);
    else await interaction.reply({ embeds: payload.embeds, components: payload.components, files: payload.files, content: payload.content ?? undefined, flags: reply.ephemeral ? EPHEMERAL : undefined });
    // /panel: the picture panel goes to the whole channel as a second message.
    if (reply.post) {
      const note = await postPanel(commandEnv, interaction, reply.post);
      if (note) await interaction.editReply(toDiscordReply({ ...reply, post: undefined, content: note }));
    }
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
    if (vendorTimer) clearInterval(vendorTimer);
    if (gameDataTimer) clearInterval(gameDataTimer);
    stopIngest?.();
    stopAlerts?.();
    stopPanels?.();
    await client.destroy();
    await handle.close();
    process.exit(0);
  });
}

await client.login(env.DISCORD_TOKEN);
