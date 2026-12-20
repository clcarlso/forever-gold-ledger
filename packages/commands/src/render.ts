import { formatAge, formatLocal, formatMoney } from "@fgl/core";
import { formatBps } from "@fgl/engine";
import type { MarketContext } from "@fgl/market";

export interface EmbedField {
  name: string;
  value: string;
  inline?: boolean;
}
export interface Embed {
  title: string;
  description?: string;
  fields?: EmbedField[];
  footer?: string;
  color?: number;
}
export interface Button {
  kind: "button";
  /** Interaction id (see interactions.ts). */
  id: string;
  label: string;
  emoji?: string;
  style?: "primary" | "secondary" | "success" | "danger";
}
export interface SelectOption {
  label: string;
  value: string;
  description?: string;
  emoji?: string;
}
export interface Select {
  kind: "select";
  id: string;
  placeholder: string;
  options: SelectOption[];
}
/** One row: up to five buttons, or one select menu. */
export type ComponentRow = Button[] | [Select];

export interface ModalInput {
  id: string;
  label: string;
  value?: string;
  placeholder?: string;
  required?: boolean;
}
/** A pop-up form. A reply that carries one shows only the form. */
export interface Modal {
  id: string;
  title: string;
  inputs: ModalInput[];
}

export interface Reply {
  ephemeral: boolean;
  content?: string;
  embeds: Embed[];
  links?: { label: string; url: string }[];
  /** Buttons and select menus under the embeds (Discord allows five rows with link buttons). */
  components?: ComponentRow[];
  modal?: Modal;
}

export const COLORS = { ok: 0x2e8b57, warn: 0xd4a017, error: 0xc0392b, info: 0x3b6ea5 };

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

/** "🟢 high" */
export function confidence(c: string): string {
  return `${CONFIDENCE_ICON[c] ?? "⚪"} ${c}`;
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
    for (const i of reply.modal.inputs) out.push(`  ${i.label}${i.value ? ` = ${i.value}` : ""}`);
    return out.join("\n");
  }
  if (reply.content) out.push(reply.content);
  for (const e of reply.embeds) {
    out.push(`== ${e.title} ==`);
    if (e.description) out.push(e.description);
    for (const f of e.fields ?? []) out.push(`-- ${f.name}\n${f.value}`);
    if (e.footer) out.push(`[${e.footer}]`);
  }
  for (const row of reply.components ?? []) {
    const first = row[0];
    if (first?.kind === "select") out.push(`[menu: ${first.placeholder}] ${first.options.map((o) => o.label).join(" | ")}`);
    else out.push((row as Button[]).map((b) => `[${b.emoji ? `${b.emoji} ` : ""}${b.label}]`).join(" "));
  }
  for (const l of reply.links ?? []) out.push(`${l.label}: ${l.url}`);
  out.push(reply.ephemeral ? "(only visible to you)" : "(visible to the channel)");
  return out.join("\n");
}

/** Keep Discord field values under the 1024-character limit. */
export function clip(text: string, max = 1000): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
