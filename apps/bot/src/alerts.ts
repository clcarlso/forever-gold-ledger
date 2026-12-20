/**
 * Alerts: the check that queues DMs after each hourly download (bot or worker),
 * and the sender that delivers them (bot only, since it is logged in to Discord).
 */
import type { Client } from "discord.js";
import { checkAlerts, markAlertFailed, markAlertSent, takePendingAlerts, type CommandEnv } from "@fgl/commands";
import { toDiscordReply } from "./discord";
import { log } from "./log";

/** Run after each hourly download: queue DMs for watchlist prices and new flips. */
export function alertCheck(env: CommandEnv): () => Promise<void> {
  return async () => {
    const r = await checkAlerts(env);
    log("info", "alert check", { users: r.users, queued: r.queued, skipped: r.skipped.length });
  };
}

/** Discord error codes that retrying will not fix: DMs closed, unknown user. */
const FINAL_CODES = new Set([50007, 10013]);

/** Send queued alert DMs every `everyMs`. Returns a stop function. */
export function startAlertDelivery(client: Client, env: CommandEnv, everyMs = 30_000): () => void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (const alert of await takePendingAlerts(env, new Date())) {
        try {
          const user = await client.users.fetch(alert.discordUserId);
          const payload = toDiscordReply(alert.reply);
          await user.send({ content: payload.content ?? undefined, embeds: payload.embeds, components: payload.components });
          await markAlertSent(env, alert.id, new Date());
          log("info", "alert sent", { id: alert.id, user: alert.discordUserId });
        } catch (err) {
          const code = (err as { code?: number }).code;
          const final = code !== undefined && FINAL_CODES.has(code);
          await markAlertFailed(env, alert, err instanceof Error ? err.message : String(err), final);
          log("warn", "alert not sent", { id: alert.id, user: alert.discordUserId, code, error: String(err) });
        }
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void run().catch((err) => log("error", "alert delivery failed", { error: String(err) })), everyMs);
  void run().catch((err) => log("error", "alert delivery failed", { error: String(err) }));
  return () => clearInterval(timer);
}
