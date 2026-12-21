/**
 * The pinned button panel, Discord side: post it after /panel (pin it if the
 * bot may, and remove the channel's older panel), and redraw every panel once
 * an hour, a little after the hourly price download.
 */
import { DiscordAPIError, type ChatInputCommandInteraction, type Client } from "discord.js";
import { forgetPanel, panelReply, postedPanels, setPanelMessage, type CommandEnv, type Reply } from "@fgl/commands";
import { toDiscordReply } from "./discord";
import { log } from "./log";

/** Discord errors that mean the panel's message or channel is gone for good. */
const GONE = new Set([10003, 10008, 50001]);

/**
 * Send /panel's picture panel to the channel as a follow-up to the (private)
 * command reply. Follow-ups need no channel permissions. Returns a note for
 * the person when the bot could not pin it.
 */
export async function postPanel(env: CommandEnv, i: ChatInputCommandInteraction, post: NonNullable<Reply["post"]>): Promise<string | null> {
  const payload = toDiscordReply(post.reply);
  const msg = await i.followUp({ content: payload.content ?? undefined, embeds: payload.embeds, components: payload.components, files: payload.files, allowedMentions: { parse: [] } });
  await setPanelMessage(env, post.panelId, msg.id);
  if (post.replacesMessageId && i.channel) await i.channel.messages.delete(post.replacesMessageId).catch(() => {});
  try {
    await msg.pin();
    return null;
  } catch (err) {
    log("warn", "panel not pinned", { channel: i.channelId, error: String(err) });
    return "📌 I can't pin messages here. Long-press the panel and tap **Pin Message**, or give the bot the Pin Messages permission.";
  }
}

/** Redraw every posted panel. One that fails is skipped; a deleted one is forgotten. */
export async function refreshPanels(client: Client, env: CommandEnv): Promise<void> {
  for (const row of await postedPanels(env)) {
    try {
      const channel = await client.channels.fetch(row.channelId);
      if (!channel || !channel.isTextBased()) throw Object.assign(new Error("channel not found"), { code: 10003 });
      const payload = toDiscordReply(await panelReply(env, row));
      await channel.messages.edit(row.messageId!, { content: payload.content ?? null, embeds: payload.embeds, components: payload.components, files: payload.files, attachments: [] });
      log("info", "panel redrawn", { panel: row.id, channel: row.channelId });
    } catch (err) {
      const code = err instanceof DiscordAPIError ? Number(err.code) : (err as { code?: number }).code;
      if (code !== undefined && GONE.has(code)) {
        await forgetPanel(env, row.id);
        log("info", "panel forgotten", { panel: row.id, code });
      } else log("warn", "panel redraw failed", { panel: row.id, error: String(err) });
    }
  }
}

/** Redraw panels at :12 past every hour (the download runs at :05). Returns a stop function. */
export function startPanelRefresh(client: Client, env: CommandEnv): () => void {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const schedule = () => {
    if (stopped) return;
    const now = Date.now();
    const next = Math.ceil((now - 12 * 60_000 + 1) / 3600_000) * 3600_000 + 12 * 60_000;
    timer = setTimeout(async () => {
      await refreshPanels(client, env).catch((err) => log("error", "panel redraw failed", { error: String(err) }));
      schedule();
    }, next - now);
  };
  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
