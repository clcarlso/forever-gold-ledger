/**
 * Buttons, pick lists and pop-up forms for search, prices, deals and the
 * portfolio. The commands package decides what each one does
 * (interactions.ts); this file only speaks Discord. The settings panel's own
 * controls go through handleComponent in index.ts.
 */
import type { ButtonInteraction, ModalSubmitInteraction, StringSelectMenuInteraction } from "discord.js";
import { formFor, interact, parseCid, responseMode, type CommandEnv } from "@fgl/commands";
import { EPHEMERAL, modalFields, toDiscordModal, toDiscordReply } from "./discord";

type ComponentInteraction = ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;

/** True when the id belongs to these quick actions. */
export function isQuickAction(customId: string): boolean {
  return parseCid(customId) !== null;
}

export async function handleQuickAction(env: CommandEnv, i: ComponentInteraction): Promise<void> {
  const parsed = parseCid(i.customId);
  if (!parsed) return;
  const values = i.isStringSelectMenu() ? i.values : [];
  const mode = responseMode(parsed.action);

  // A form has to be the first answer to the click, before any work.
  if (mode === "form" && !i.isModalSubmit()) {
    const form = formFor(i.customId, values);
    if (form) return i.showModal(toDiscordModal(form));
  }

  // "update" replaces the message the click came from; a form opened from a
  // slash command has no message to replace, so it gets a new one. Prices and
  // deals can take a few seconds, so the answer is always deferred.
  const update = mode === "update" && (!i.isModalSubmit() || i.isFromMessage());
  if (update) await (i as ButtonInteraction).deferUpdate();
  else await i.deferReply({ flags: EPHEMERAL });

  const reply = await interact(env, {
    customId: i.customId,
    values,
    fields: i.isModalSubmit() ? modalFields(i) : {},
    interactionId: i.id,
    caller: { discordUserId: i.user.id, displayName: i.user.username, guildId: i.guildId },
  });
  if (reply.modal) return; // forms were handled above
  await i.editReply(toDiscordReply(reply));
}
