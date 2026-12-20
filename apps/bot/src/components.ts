/**
 * Buttons, select menus and pop-up forms (modals). The commands package decides
 * what each one does (interactions.ts); this file only speaks Discord.
 */
import type { ButtonInteraction, ModalSubmitInteraction, StringSelectMenuInteraction } from "discord.js";
import { formFor, interact, parseCid, responseMode, type CommandEnv } from "@fgl/commands";
import { EPHEMERAL, toDiscordModal, toDiscordReply } from "./discord";

type ComponentInteraction = ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;

export async function handleComponent(env: CommandEnv, i: ComponentInteraction): Promise<void> {
  const parsed = parseCid(i.customId);
  if (!parsed) return; // not ours
  const values = i.isStringSelectMenu() ? i.values : [];
  const mode = responseMode(parsed.action);

  // A form has to be the first answer to the click, before any work.
  if (mode === "form" && !i.isModalSubmit()) {
    const form = formFor(i.customId, values);
    if (form) return i.showModal(toDiscordModal(form));
  }

  // "update" replaces the message the click came from; a form opened from a
  // slash command has no message to replace, so it gets a new one.
  const update = mode === "update" && (!i.isModalSubmit() || i.isFromMessage());
  if (update) await (i as ButtonInteraction).deferUpdate();
  else await i.deferReply({ flags: EPHEMERAL });

  const fields: Record<string, string> = {};
  if (i.isModalSubmit()) for (const [id, c] of i.fields.fields) if ("value" in c && typeof c.value === "string") fields[id] = c.value;

  const reply = await interact(env, {
    customId: i.customId,
    values,
    fields,
    interactionId: i.id,
    caller: { discordUserId: i.user.id, displayName: i.user.username, guildId: i.guildId },
  });
  if (reply.modal) return; // forms were handled above
  await i.editReply(toDiscordReply(reply));
}
