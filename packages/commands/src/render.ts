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
export interface Reply {
  ephemeral: boolean;
  content?: string;
  embeds: Embed[];
  links?: { label: string; url: string }[];
}

export const COLORS = { ok: 0x2e8b57, warn: 0xd4a017, error: 0xc0392b, info: 0x3b6ea5 };

export const g = formatMoney;
export const pct = formatBps;

/** Every public-market response carries the market, snapshot time and data source. */
export function marketFooter(ctx: MarketContext, timeZone: string): string {
  const snap = ctx.snapshot
    ? `snapshot ${formatLocal(ctx.snapshot.observedAt, timeZone)} (${formatAge(ctx.now.getTime() - ctx.snapshot.observedAt.getTime())} old, ${ctx.freshness.status})`
    : "no stored listings";
  return `${ctx.market.label} · ${ctx.sourceLabel} · ${snap}`;
}

export function errorReply(message: string): Reply {
  return { ephemeral: true, embeds: [{ title: "Couldn't do that", description: message, color: COLORS.error }] };
}

/** Plain-text rendering, used by the CLI harness and logs. */
export function renderText(reply: Reply): string {
  const out: string[] = [];
  if (reply.content) out.push(reply.content);
  for (const e of reply.embeds) {
    out.push(`== ${e.title} ==`);
    if (e.description) out.push(e.description);
    for (const f of e.fields ?? []) out.push(`-- ${f.name}\n${f.value}`);
    if (e.footer) out.push(`[${e.footer}]`);
  }
  for (const l of reply.links ?? []) out.push(`${l.label}: ${l.url}`);
  out.push(reply.ephemeral ? "(only visible to you)" : "(visible to the channel)");
  return out.join("\n");
}

/** Keep Discord field values under the 1024-character limit. */
export function clip(text: string, max = 1000): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}
