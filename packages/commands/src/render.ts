import { formatAge, formatLocal, formatMoney } from "@fgl/core";
import { formatBps, markupTip, speedTip, trustTip, type Confidence, type Tip } from "@fgl/engine";
import type { MarketContext } from "@fgl/market";
import { cid } from "./ids";

export interface EmbedField {
  name: string;
  value: string;
  inline?: boolean;
}
export interface Embed {
  /** Empty for picture cards, whose image carries the name. */
  title: string;
  description?: string;
  fields?: EmbedField[];
  footer?: string;
  color?: number;
  /** Name of a file in Reply.files shown as the embed's large image. */
  image?: string;
  /** Image URL shown at the top right (item icons). */
  thumbnail?: string;
}
/** A select menu or button under a reply. Ids start with "fgl:" and come back through handleComponent. */
export type Control =
  | { kind: "select"; id: string; placeholder: string; options: { label: string; value: string; description?: string; selected?: boolean; emoji?: string }[] }
  /** A button with an empty or missing label shows only its emoji (picture-first replies). */
  | { kind: "button"; id: string; label?: string; style: "primary" | "secondary" | "success" | "danger"; emoji?: string };

/** A pop-up form. Selects inside a modal need Discord's label component (discord.js 14.23+). */
export interface ModalSpec {
  id: string;
  title: string;
  fields: (
    | { kind: "text"; id: string; label: string; value?: string; placeholder?: string; required?: boolean; description?: string }
    | { kind: "select"; id: string; label: string; description?: string; options: { label: string; value: string; selected?: boolean }[] }
  )[];
}

export interface Reply {
  ephemeral: boolean;
  content?: string;
  embeds: Embed[];
  links?: { label: string; url: string }[];
  /** Rows of controls (each inner array is one row; selects take a row alone). */
  controls?: Control[][];
  /** A pop-up form to show instead of a message (e.g. /search). */
  modal?: ModalSpec;
  /** Files sent with the reply (e.g. a price chart PNG an embed shows by name). */
  files?: { name: string; data: Buffer }[];
  /**
   * A second message for the whole channel, sent after this (private) one:
   * /panel's picture panel. The bot records where it landed with setPanelMessage
   * and deletes the channel's previous panel message.
   */
  post?: { reply: Reply; panelId: number; replacesMessageId: string | null };
}

/** The 📣 Share button: posts a copy of the reply in the channel (see `share` in interactions.ts). */
export function shareButton(...args: (string | number | undefined)[]): Control {
  return { kind: "button", id: cid("sh", ...args), label: "Share", emoji: "📣", style: "secondary" };
}

/** The Share button of a screen about the player's own gold: asks first whether to hide the amounts. */
export function shareChoiceButton(...args: (string | number | undefined)[]): Control {
  return { kind: "button", id: cid("shO", ...args), label: "Share", emoji: "📣", style: "secondary" };
}

/** Embed edge colors, from the game: uncommon green, quest gold, error red and frame bronze. */
export const COLORS = { ok: 0x1eff00, warn: 0xffd100, error: 0xff4040, info: 0xb8954a };

export const g = formatMoney;
export const pct = formatBps;

/**
 * Rounded money for scanning: drops copper at 1g and above, and silver at 100g
 * and above. Use only where an estimate is shown (profit, totals); prices the
 * player types or must not exceed stay exact with `g`.
 */
export function gs(copper: number): string {
  const abs = Math.abs(copper);
  if (abs >= 1_000_000) return formatMoney(Math.sign(copper) * Math.round(abs / 10_000) * 10_000);
  if (abs >= 10_000) return formatMoney(Math.sign(copper) * Math.round(abs / 100) * 100);
  return formatMoney(copper);
}

/** "+1g 45s" / "-3s 2c": signed, rounded money for profit and change. */
export function signed(copper: number): string {
  return copper > 0 ? `+${gs(copper)}` : gs(copper);
}

/** Return on cost, short: "38%", "1,972%". */
export function roi(bps: number | null): string {
  if (bps === null) return "n/a";
  const p = bps / 100;
  return Math.abs(p) >= 100 ? `${Math.round(p).toLocaleString("en-US")}%` : `${p.toFixed(Math.abs(p) >= 10 ? 0 : 1)}%`;
}

export const CONFIDENCE_ICON: Record<string, string> = { high: "🟢", medium: "🟡", low: "🔴" };

/** "🟢 high" (kept for older callers; deal and craft replies use dealTips instead). */
export function confidence(c: string): string {
  return `${CONFIDENCE_ICON[c] ?? "⚪"} ${c}`;
}

/** "⚡ Sells fast": a plain-language tip with its icon. */
export function tip(t: Tip | null): string {
  return t ? `${t.icon} ${t.text}` : "";
}

/** Plain-language tips for a deal or craft, in place of percentages and confidence labels. */
export function dealTips(d: { kind?: "flip" | "vendor"; expectedDays?: number; confidence: Confidence }): string {
  if (d.kind === "vendor") return dots("⚡ Instant sale", d.confidence === "high" ? "✅ Sure thing" : "🔎 Check the vendor price in game");
  return dots(d.expectedDays !== undefined && tip(speedTip(d.expectedDays)), tip(trustTip(d.confidence)));
}

/** "📈 **+1g 20s** · good markup": profit with a plain word on its size. */
export function profitLine(profit: number, roiBps: number | null): string {
  return dots(`📈 **${signed(profit)}**`, markupTip(roiBps)?.text);
}

/** "under a day", "about a day", "~2.5 days" */
export function sellTime(days: number): string {
  if (days < 1) return "under a day";
  if (days < 1.5) return "about a day";
  return `~${days.toFixed(days < 10 ? 1 : 0)} days`;
}

/** Join the non-empty parts of a line with a middle dot. */
export function dots(...parts: (string | false | 0 | null | undefined)[]): string {
  return parts.filter(Boolean).join(" · ");
}

/** Every public-market response carries the market, snapshot time and data source. */
export function marketFooter(ctx: MarketContext, timeZone: string): string {
  const snap = ctx.snapshot
    ? `snapshot ${formatLocal(ctx.snapshot.observedAt, timeZone)}, ${formatAge(ctx.now.getTime() - ctx.snapshot.observedAt.getTime())} old${ctx.freshness.status === "fresh" ? "" : ` (${ctx.freshness.status})`}`
    : "no stored listings";
  return `${ctx.market.label} · ${ctx.sourceLabel} · ${snap}`;
}

export function errorReply(message: string): Reply {
  return { ephemeral: true, embeds: [{ title: "Couldn't do that", description: message, color: COLORS.error }] };
}

/** Plain-text rendering, used by the CLI harness and logs. */
export function renderText(reply: Reply): string {
  const out: string[] = [];
  if (reply.modal) {
    out.push(`[form: ${reply.modal.title}]`);
    for (const i of reply.modal.fields) out.push(`  ${i.label}${i.kind === "text" && i.value ? ` = ${i.value}` : ""}`);
    return out.join("\n");
  }
  if (reply.content) out.push(reply.content);
  for (const e of reply.embeds) {
    if (e.title) out.push(`== ${e.title} ==`);
    if (e.description) out.push(e.description);
    for (const f of e.fields ?? []) out.push(`-- ${f.name}\n${f.value}`);
    if (e.image) out.push(`[image: ${e.image}]`);
    if (e.footer) out.push(`[${e.footer}]`);
  }
  for (const row of reply.controls ?? []) {
    out.push(row.map((c) => (c.kind === "select" ? `[menu: ${c.placeholder}] ${c.options.map((o) => o.label).join(" | ")}` : `[${[c.emoji, c.label].filter(Boolean).join(" ")}]`)).join(" "));
  }
  for (const l of reply.links ?? []) out.push(`${l.label}: ${l.url}`);
  out.push(reply.ephemeral ? "(only visible to you)" : "(visible to the channel)");
  return out.join("\n");
}

/** Keep Discord field values under the 1024-character limit. */
export function clip(text: string, max = 1000): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
