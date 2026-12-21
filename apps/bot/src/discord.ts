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

/** Discord rejects a message whose embeds hold more than 6000 characters in total. */
export const EMBED_TOTAL_MAX = 6000;
const CONTENT_MAX = 2000;

type CleanEmbed = { title?: string; description?: string; color?: number; fields: { name: string; value: string; inline?: boolean }[]; footer?: string; image?: string; thumbnail?: string };

const embedSize = (e: CleanEmbed) => (e.title?.length ?? 0) + (e.description?.length ?? 0) + (e.footer?.length ?? 0) + e.fields.reduce((n, f) => n + f.name.length + f.value.length, 0);

/**
 * Keeps all embeds under Discord's 6000-character total: drops fields from the
 * end (the last one, usually sources and credits, stays), then shortens
 * descriptions. Without this a long detailed view fails to send at all.
 */
export function fitEmbeds(embeds: CleanEmbed[], max = EMBED_TOTAL_MAX): CleanEmbed[] {
  const out = embeds.map((e) => ({ ...e, fields: [...e.fields] }));
  const total = () => out.reduce((n, e) => n + embedSize(e), 0);
  for (let i = out.length - 1; i >= 0 && total() > max; i--) {
    const e = out[i]!;
    let dropped = 0;
    while (total() > max && e.fields.length > 1) {
      e.fields.splice(e.fields.length - 2, 1);
      dropped++;
    }
    if (dropped && e.fields.length) e.footer = clip(`${e.footer ? `${e.footer} · ` : ""}More in the picture views`, 2048);
  }
  for (let i = out.length - 1; i >= 0 && total() > max; i--) {
    const e = out[i]!;
    const over = total() - max;
    if (e.description) e.description = clip(e.description, Math.max(0, e.description.length - over - 1));
    if (total() > max) e.fields = e.fields.map((f) => ({ ...f, value: clip(f.value, Math.max(16, f.value.length - (total() - max) - 1)) }));
  }
  return out;
}

/**
 * Links in message text unfurl into big preview cards (embeds don't). Wrapping
 * the address in <> keeps the link clickable without the preview.
 */
export function noPreviews(s: string): string {
  return s
    .replace(/\]\((?!<)(https?:\/\/[^\s)]+)\)/g, "](<$1>)")
    .replace(/(^|[\s(])(?<![<(])(https?:\/\/[^\s<>)]+)/g, "$1<$2>");
}

function clip(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`;
}

export function toDiscordReply(reply: Reply): InteractionEditReplyOptions {
  const hasFile = (name?: string) => !!name && !!reply.files?.some((f) => f.name === name);
  let content = reply.content;
  const kept: CleanEmbed[] = [];
  for (const e of reply.embeds.slice(0, 10)) {
    const fields = (e.fields ?? []).slice(0, 25).map((f) => ({ name: clip(f.name, 256), value: clip(f.value || "—", 1024), inline: f.inline }));
    // A picture card (no title, no fields) is sent as a plain picture with its
    // text above it: Discord shows a bare attachment much bigger than an embed image.
    if (!e.title && !fields.length && hasFile(e.image)) {
      const text = [content, e.description, e.footer && `-# ${e.footer.replace(/\n/g, " ")}`].filter(Boolean).join("\n");
      content = clip(text, CONTENT_MAX);
      continue;
    }
    kept.push({
      title: e.title ? clip(e.title, 256) : undefined,
      description: e.description ? clip(e.description, 4096) : undefined,
      color: e.color,
      fields,
      footer: e.footer ? clip(e.footer, 2048) : undefined,
      image: hasFile(e.image) ? e.image : undefined,
      thumbnail: e.thumbnail,
    });
  }
  const embeds = fitEmbeds(kept).map((e) => {
    const eb = new EmbedBuilder();
    if (e.title) eb.setTitle(e.title);
    if (e.description) eb.setDescription(e.description);
    if (e.color !== undefined) eb.setColor(e.color);
    if (e.fields.length) eb.addFields(e.fields);
    if (e.footer) eb.setFooter({ text: e.footer });
    if (e.image) eb.setImage(`attachment://${e.image}`);
    if (e.thumbnail) eb.setThumbnail(e.thumbnail);
    return eb;
  });
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = uniqueControls(reply.controls ?? [])
    .slice(0, reply.links?.length ? 4 : 5)
    .map(controlRow);
  if (reply.links?.length) {
    components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(...reply.links.slice(0, 5).map((l) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(l.label).setURL(l.url))));
  }
  // attachments: [] drops a previous chart when a button replaces the message.
  const files = (reply.files ?? []).map((f) => new AttachmentBuilder(f.data, { name: f.name }));
  // content: "" clears old text when a button swaps a picture for the detailed view.
  return { content: content ? clip(noPreviews(content), CONTENT_MAX) : "", embeds, components, files, attachments: [] };
}

/**
 * Discord refuses a whole message if two components share a custom id, so a
 * repeated id keeps only its first button (and an emptied row is dropped).
 */
export function uniqueControls(rows: Control[][]): Control[][] {
  const seen = new Set<string>();
  return rows
    .map((row) =>
      row.filter((c) => {
        if (seen.has(c.id)) return false;
        seen.add(c.id);
        return true;
      }),
    )
    .filter((row) => row.length);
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
      // Discord needs a label or an emoji.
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
