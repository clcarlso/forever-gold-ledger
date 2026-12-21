import {
  AttachmentBuilder,
  ApplicationIntegrationType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ComponentType,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ModalSubmitInteraction,
  SlashCommandBuilder,
  SlashCommandSubcommandBuilder,
  type ChatInputCommandInteraction,
  type InteractionEditReplyOptions,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import { COMMANDS, type CommandSpec, type Control, type Invocation, type ModalSpec, type OptionSpec, type Reply } from "@fgl/commands";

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
    caller: { discordUserId: i.user.id, displayName: i.user.username, guildId: i.guildId, channelId: i.channelId },
  };
}

export function toDiscordReply(reply: Reply): InteractionEditReplyOptions {
  const embeds = reply.embeds.slice(0, 10).map((e) => {
    const eb = new EmbedBuilder();
    // Picture cards leave the title empty: the image already names the item.
    if (e.title) eb.setTitle(e.title.slice(0, 256));
    if (e.description) eb.setDescription(e.description.slice(0, 4000));
    if (e.color !== undefined) eb.setColor(e.color);
    if (e.fields?.length) eb.addFields(e.fields.slice(0, 25).map((f) => ({ name: f.name.slice(0, 256), value: (f.value || "—").slice(0, 1024), inline: f.inline })));
    if (e.footer) eb.setFooter({ text: e.footer.slice(0, 2048) });
    if (e.image && reply.files?.some((f) => f.name === e.image)) eb.setImage(`attachment://${e.image}`);
    if (e.thumbnail) eb.setThumbnail(e.thumbnail);
    return eb;
  });
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = (reply.controls ?? []).slice(0, 4).map(controlRow);
  if (reply.links?.length) {
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(...reply.links.slice(0, 5).map((l) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(l.label).setURL(l.url))));
  }
  // attachments: [] drops a previous chart when a button replaces the message.
  const files = (reply.files ?? []).map((f) => new AttachmentBuilder(f.data, { name: f.name }));
  return { content: reply.content, embeds, components, files, attachments: [] };
}

const BUTTON_STYLE = { primary: ButtonStyle.Primary, secondary: ButtonStyle.Secondary, success: ButtonStyle.Success, danger: ButtonStyle.Danger } as const;

function selectMenu(id: string, placeholder: string, options: { label: string; value: string; description?: string; selected?: boolean; emoji?: string }[]): StringSelectMenuBuilder {
  return new StringSelectMenuBuilder()
    .setCustomId(id)
    .setPlaceholder(placeholder.slice(0, 150))
    .addOptions(
      options.slice(0, 25).map((o) => ({ label: o.label.slice(0, 100), value: o.value, description: o.description?.slice(0, 100), default: o.selected, emoji: o.emoji })),
    );
}

function controlRow(row: Control[]): ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder> {
  const select = row.find((c) => c.kind === "select");
  if (select && select.kind === "select") return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(selectMenu(select.id, select.placeholder, select.options));
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    ...row.slice(0, 5).flatMap((c) => {
      if (c.kind !== "button") return [];
      const b = new ButtonBuilder().setCustomId(c.id).setStyle(BUTTON_STYLE[c.style]);
      // Icon-only buttons have no label; Discord needs a label or an emoji.
      if (c.label) b.setLabel(c.label.slice(0, 80));
      else if (!c.emoji) b.setLabel("•");
      if (c.emoji) b.setEmoji(c.emoji);
      return [b];
    }),
  );
}

/** A pop-up form: text boxes and (inside labels) select menus. */
export function toDiscordModal(spec: ModalSpec): ModalBuilder {
  const m = new ModalBuilder().setCustomId(spec.id).setTitle(spec.title.slice(0, 45));
  for (const f of spec.fields.slice(0, 5)) {
    const label = new LabelBuilder().setLabel(f.label.slice(0, 45));
    if (f.description) label.setDescription(f.description.slice(0, 100));
    if (f.kind === "select") {
      label.setStringSelectMenuComponent(selectMenu(f.id, f.label, f.options).setRequired(true));
    } else {
      const t = new TextInputBuilder().setCustomId(f.id).setStyle(TextInputStyle.Short).setRequired(!!f.required);
      if (f.value) t.setValue(f.value.slice(0, 4000));
      if (f.placeholder) t.setPlaceholder(f.placeholder.slice(0, 100));
      label.setTextInputComponent(t);
    }
    m.addLabelComponents(label);
  }
  return m;
}

/** Text boxes by id, and each select menu as its first chosen value. */
export function modalFields(i: ModalSubmitInteraction): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, f] of i.fields.fields) {
    if (f.type === ComponentType.TextInput) out[id] = f.value;
    else if (f.type === ComponentType.StringSelect) out[id] = f.values[0] ?? "";
  }
  return out;
}

export const EPHEMERAL = MessageFlags.Ephemeral;
