import {
  ApplicationIntegrationType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  SlashCommandSubcommandBuilder,
  type ChatInputCommandInteraction,
  type InteractionEditReplyOptions,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import { COMMANDS, type CommandSpec, type Button, type ComponentRow, type Invocation, type Modal, type OptionSpec, type Reply } from "@fgl/commands";

type OptionHost = SlashCommandBuilder | SlashCommandSubcommandBuilder;

function addOption(b: OptionHost, o: OptionSpec): void {
  switch (o.type) {
    case "string":
      b.addStringOption((x) => {
        x.setName(o.name).setDescription(o.description).setRequired(!!o.required);
        if (o.autocomplete) x.setAutocomplete(true);
        if (o.choices) x.addChoices(...o.choices);
        return x;
      });
      break;
    case "integer":
      b.addIntegerOption((x) => {
        x.setName(o.name).setDescription(o.description).setRequired(!!o.required);
        if (o.min !== undefined) x.setMinValue(o.min);
        if (o.max !== undefined) x.setMaxValue(o.max);
        return x;
      });
      break;
    case "number":
      b.addNumberOption((x) => {
        x.setName(o.name).setDescription(o.description).setRequired(!!o.required);
        if (o.min !== undefined) x.setMinValue(o.min);
        if (o.max !== undefined) x.setMaxValue(o.max);
        return x;
      });
      break;
    case "boolean":
      b.addBooleanOption((x) => x.setName(o.name).setDescription(o.description).setRequired(!!o.required));
      break;
  }
}

/** Build the guild command payloads. No default member permissions are required; guild-only. */
export function buildCommand(spec: CommandSpec): RESTPostAPIChatInputApplicationCommandsJSONBody {
  const b = new SlashCommandBuilder()
    .setName(spec.name)
    .setDescription(spec.description)
    .setContexts(InteractionContextType.Guild)
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall);
  if (spec.subcommands) {
    for (const sub of spec.subcommands) {
      b.addSubcommand((s) => {
        s.setName(sub.name).setDescription(sub.description);
        for (const o of sub.options) addOption(s, o);
        return s;
      });
    }
  } else {
    for (const o of spec.options ?? []) addOption(b, o);
  }
  return b.toJSON();
}

export function buildAllCommands(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return COMMANDS.map(buildCommand);
}

export function invocationFromInteraction(i: ChatInputCommandInteraction): Invocation {
  const options: Invocation["options"] = {};
  const sub = i.options.getSubcommand(false) ?? undefined;
  const data = sub ? (i.options.data[0]?.options ?? []) : i.options.data;
  for (const o of data) options[o.name] = o.value as string | number | boolean | undefined;
  return {
    name: i.commandName,
    subcommand: sub,
    options,
    interactionId: i.id,
    caller: { discordUserId: i.user.id, displayName: i.user.username, guildId: i.guildId },
  };
}

export function toDiscordReply(reply: Reply): InteractionEditReplyOptions {
  const embeds = reply.embeds.slice(0, 10).map((e) => {
    const eb = new EmbedBuilder().setTitle(e.title.slice(0, 256));
    if (e.description) eb.setDescription(e.description.slice(0, 4000));
    if (e.color !== undefined) eb.setColor(e.color);
    if (e.fields?.length) eb.addFields(e.fields.slice(0, 25).map((f) => ({ name: f.name.slice(0, 256), value: (f.value || "—").slice(0, 1024), inline: f.inline })));
    if (e.footer) eb.setFooter({ text: e.footer.slice(0, 2048) });
    return eb;
  });
  const rows = (reply.components ?? []).map(toActionRow);
  if (reply.links?.length) {
    rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(...reply.links.slice(0, 5).map((l) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(l.label).setURL(l.url))));
  }
  // Discord allows five rows; the link row (dashboard) is the one to drop.
  const components = rows.slice(0, 5);
  return { content: reply.content, embeds, components };
}

const STYLE = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger } as const;

function toActionRow(row: ComponentRow): ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder> {
  const first = row[0];
  if (first?.kind === "select") {
    const menu = new StringSelectMenuBuilder()
      .setCustomId(first.id)
      .setPlaceholder(first.placeholder.slice(0, 150))
      .addOptions(
        first.options.slice(0, 25).map((o) => ({
          label: o.label.slice(0, 100),
          value: o.value.slice(0, 100),
          ...(o.description ? { description: o.description.slice(0, 100) } : {}),
          ...(o.emoji ? { emoji: o.emoji } : {}),
        })),
      );
    return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
  }
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...(row as Button[]).slice(0, 5).map((b) => {
      const btn = new ButtonBuilder().setCustomId(b.id).setLabel(b.label.slice(0, 80)).setStyle(STYLE[b.style ?? "secondary"]);
      if (b.emoji) btn.setEmoji(b.emoji);
      return btn;
    }),
  );
}

/** A pop-up form (modal). Discord allows five text inputs. */
export function toDiscordModal(modal: Modal): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(modal.id)
    .setTitle(modal.title.slice(0, 45))
    .addComponents(
      ...modal.inputs.slice(0, 5).map((i) => {
        const input = new TextInputBuilder().setCustomId(i.id).setLabel(i.label.slice(0, 45)).setStyle(TextInputStyle.Short).setRequired(i.required ?? true);
        if (i.value) input.setValue(i.value.slice(0, 4000));
        if (i.placeholder) input.setPlaceholder(i.placeholder.slice(0, 100));
        return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
      }),
    );
}

export const EPHEMERAL = MessageFlags.Ephemeral;
